const express = require("express");
const { createAuthMiddleware } = require("./auth");
const { isValidGroupId, groupKindOf } = require("./groups");
const { computeMatchSettlement, loadOwnerUids, createPayoutResolver, settlementRef, ledgerCol, applyBankDelta } = require("./settlement");
const {
  deriveMemberAccountStatus,
  suggestUsername,
  createMemberAccountForMember,
  linkExistingAccountToMember,
  unlinkAccountFromMember,
  resetMemberAccountPassword,
  createMemberInvite,
  createGroupJoinLink,
  getGroupJoinLinkStatus,
  revokeGroupJoinLink,
} = require("./accountService");
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
  if (err?.status) return res.status(err.status).json(err.payload || { error: err.message });
  console.error("Group route error:", err);
  return res.status(500).json({ error: "INTERNAL_ERROR" });
});
function createGroupRouter({ db, auth, FieldValue, slack, env = process.env, onMatchOpened = null }) {
  const router = express.Router();
  const { requireUser, requireGroupRole } = createAuthMiddleware({ db, auth });
  const manager = [requireUser, requireGroupRole({ manager: true }), wrap(async (req, res, next) => {
    if (!isValidGroupId(req.params.groupId)) return res.status(400).json({ error: "INVALID_GROUP" });
    const group = await db.collection("groups").doc(req.params.groupId).get();
    if (!group.exists) return res.status(404).json({ error: "NOT_FOUND" });
    req.group = group.data();
    if (groupKindOf(req.group) !== "sports" && /\/(templates|matches)(\/|$)|\/settings\/schedule(\/|$)/.test(req.path)) return res.status(400).json({ error: "SPORTS_NOT_SUPPORTED" });
    next();
  })];
  const settingsRef = (gid) => db.collection("groups").doc(gid).collection("settings").doc("slack");
  router.get("/:groupId/settings", ...manager, wrap(async (req, res) => {
    const data = (await settingsRef(req.params.groupId).get()).data();
    res.json({ slackEnabled: !!data?.enabled, channelId: data?.channelId || null, channelLabel: data?.channelLabel || "", botConfigured: Boolean(env.SLACK_BOT_TOKEN),
      lastTestAt: data?.lastTestAt ? { seconds: data.lastTestAt.seconds } : null, lastError: data?.lastError || null });
  }));
  router.put("/:groupId/settings", ...manager, wrap(async (req, res) => {
    const input = req.body.channelId;
    if (input !== undefined && input !== null && typeof input !== "string") return res.status(400).json({ error: "INVALID_CHANNEL" });
    const channelId = input?.trim().toUpperCase() || null;
    if (channelId && !/^[CG][A-Z0-9]{8,}$/.test(channelId)) return res.status(400).json({ error: "INVALID_CHANNEL" });
    const channelLabel = typeof req.body.channelLabel === "string" ? req.body.channelLabel.trim() : "";
    await settingsRef(req.params.groupId).set({ enabled: Boolean(channelId), channelId, channelLabel, updatedBy: req.uid, updatedAt: FieldValue.serverTimestamp() });
    res.json({ ok: true });
  }));
  router.post("/:groupId/settings/slack-test", ...manager, wrap(async (req, res) => {
    if (!env.SLACK_BOT_TOKEN) return res.status(503).json({ error: "SLACK_NOT_CONFIGURED" });
    const data = (await settingsRef(req.params.groupId).get()).data();
    if (!data?.enabled || !data.channelId) return res.status(400).json({ error: "SLACK_CHANNEL_MISSING" });
    const result = await slack.postToSlackDetailed({ text: `✅ Kết nối Slack cho nhóm ${req.group.name} thành công.` }, { channelId: data.channelId });
    if (!result.muted) await settingsRef(req.params.groupId).set({ lastTestAt: FieldValue.serverTimestamp(), lastError: result.ok ? null : "SLACK_TEST_FAILED" }, { merge: true });
    if (result.ok) return res.json({ ok: true, ...(result.muted ? { muted: true } : {}) });
    if (result.error === "not_in_channel") return res.status(400).json({ error: "SLACK_NOT_IN_CHANNEL" });
    if (result.error === "channel_not_found") return res.status(400).json({ error: "SLACK_CHANNEL_NOT_FOUND" });
    res.status(502).json({ error: "SLACK_ERROR", slackError: result.error });
  }));

  // Payout Recipient Settings (VietQR / Bank Account)
  const payoutRef = (gid) => db.collection("groups").doc(gid).collection("settings").doc("payout");
  router.get("/:groupId/settings/payout", ...manager, wrap(async (req, res) => {
    const snap = await payoutRef(req.params.groupId).get();
    const data = snap.exists ? snap.data() : {};
    res.json({
      bankBin: data.bankBin || "",
      bankName: data.bankName || "",
      accountNumber: data.accountNumber || "",
      accountHolder: data.accountHolder || "",
      qrCodeUrl: data.qrCodeUrl || "",
    });
  }));

  router.put("/:groupId/settings/payout", ...manager, wrap(async (req, res) => {
    const { bankBin, bankName, accountNumber, accountHolder, qrCodeUrl } = req.body;
    await payoutRef(req.params.groupId).set({
      bankBin: typeof bankBin === "string" ? bankBin.trim() : "",
      bankName: typeof bankName === "string" ? bankName.trim() : "",
      accountNumber: typeof accountNumber === "string" ? accountNumber.trim() : "",
      accountHolder: typeof accountHolder === "string" ? accountHolder.trim().toUpperCase() : "",
      qrCodeUrl: typeof qrCodeUrl === "string" ? qrCodeUrl.trim() : "",
      updatedBy: req.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    res.json({ ok: true });
  }));

  // Refund recipient for one match: payer's account payout first, then the legacy group payout.
  router.get("/:groupId/matches/:matchId/payout-recipient", ...manager, wrap(async (req, res) => {
    const snap = await db.collection("matches").doc(req.params.matchId).get();
    if (!snap.exists) return res.status(404).json({ error: "MATCH_NOT_FOUND" });
    const m = snap.data();
    if (m.groupId && m.groupId !== req.params.groupId) return res.status(403).json({ error: "MATCH_WRONG_GROUP" });
    let payerAccountUid = null;
    if (m.paidByMemberId) {
      const mem = await db.collection("members").doc(m.paidByMemberId).get();
      payerAccountUid = mem.exists ? (mem.data().accountUid || null) : null;
    }
    const recipient = await createPayoutResolver(db)({
      groupId: req.params.groupId,
      payerAccountUid,
      isManagerPayer: !m.paidByMemberId,
      groupOwnerUid: req.group.ownerUid || req.group.createdBy,
    });
    res.json({ recipient });
  }));

  // When the super admin marks a refund as paid out from a group page, the money
  // leaves the platform bank account too: keep the bank balance ledger in sync.
  const isPlatformOwnerUid = async (uid) => {
    const acc = await db.collection("platformAccounts").doc(uid).get();
    return acc.exists && acc.data().role === "owner";
  };

  // Match Payout Settlement Status
  router.post("/:groupId/matches/:matchId/payout", ...manager, wrap(async (req, res) => {
    const matchRef = db.collection("matches").doc(req.params.matchId);
    const snap = await matchRef.get();
    if (!snap.exists) return res.status(404).json({ error: "MATCH_NOT_FOUND" });
    const matchData = snap.data();
    if (matchData.groupId && matchData.groupId !== req.params.groupId) {
      return res.status(403).json({ error: "MATCH_WRONG_GROUP" });
    }

    const validStatuses = ["PAID_OUT", "READY_FOR_PAYOUT", "COLLECTING"];
    const status = validStatuses.includes(req.body.payoutStatus) ? req.body.payoutStatus : "PAID_OUT";
    const updateData = {
      payoutStatus: status,
      payoutNote: typeof req.body.note === "string" ? req.body.note.trim() : "",
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (status === "PAID_OUT") {
      updateData.paidOutAt = FieldValue.serverTimestamp();
      updateData.paidOutBy = req.uid;
    } else {
      updateData.paidOutAt = null;
      updateData.paidOutBy = null;
    }

    const batch = db.batch();
    const wasPaidOut = matchData.payoutStatus === "PAID_OUT";
    if (status === "PAID_OUT" && !wasPaidOut && await isPlatformOwnerUid(req.uid)) {
      const ownerUids = await loadOwnerUids(db);
      ownerUids.add(req.uid);
      const calc = await computeMatchSettlement({ db, matchId: snap.id, match: { ...matchData, groupId: matchData.groupId || req.params.groupId }, ownerUids });
      const anchorSnap = await settlementRef(db).get();
      const ledgerRef = ledgerCol(db).doc();
      const moved = !calc.isOwnerPayer && calc.netPayoutAmount > 0 && applyBankDelta({
        writer: batch, db, FieldValue, anchorSnap, ledgerId: ledgerRef.id,
        entry: { type: "out", source: "settle", amount: calc.netPayoutAmount, groupId: req.params.groupId, matchIds: [snap.id], note: updateData.payoutNote || "Hoàn tiền ứng sân", createdBy: req.uid },
      });
      if (moved) Object.assign(updateData, { bankLedgerOutId: ledgerRef.id, bankLedgerOutAmount: calc.netPayoutAmount });
    } else if (status !== "PAID_OUT" && wasPaidOut && Number(matchData.bankLedgerOutAmount) > 0) {
      // Undo of a tracked refund: put the money back so the balance does not drift.
      const anchorSnap = await settlementRef(db).get();
      applyBankDelta({
        writer: batch, db, FieldValue, anchorSnap, ledgerId: `reverse_${matchData.bankLedgerOutId || snap.id}_${Date.now()}`,
        entry: { type: "in", source: "settle_reverse", amount: Number(matchData.bankLedgerOutAmount), groupId: req.params.groupId, matchIds: [snap.id], note: "Huỷ hoàn tiền ứng sân", createdBy: req.uid },
      });
      Object.assign(updateData, { bankLedgerOutId: null, bankLedgerOutAmount: null });
    }
    batch.update(matchRef, updateData);
    await batch.commit();
    res.json({ ok: true, payoutStatus: status });
  }));

  // Batch Payout for Matches in Group
  router.post("/:groupId/matches/batch-payout", ...manager, wrap(async (req, res) => {
    const { matchIds, allPast, note } = req.body;
    let targetIds = Array.isArray(matchIds) ? matchIds : [];
    if (allPast) {
      const snap = await db.collection("matches")
        .where("groupId", "==", req.params.groupId)
        .get();
      const nowMs = Date.now();
      snap.docs.forEach((d) => {
        const m = d.data();
        if (m.payoutStatus !== "PAID_OUT") {
          const dTime = m.date?.toDate ? m.date.toDate().getTime() : (new Date(m.date)).getTime();
          if (dTime < nowMs) {
            targetIds.push(d.id);
          }
        }
      });
    }

    if (targetIds.length === 0) {
      return res.json({ ok: true, count: 0 });
    }

    const batch = db.batch();
    targetIds.forEach((mId) => {
      batch.update(db.collection("matches").doc(mId), {
        payoutStatus: "PAID_OUT",
        paidOutAt: FieldValue.serverTimestamp(),
        paidOutBy: req.uid,
        payoutNote: note || "Batch settled by Manager",
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();

    res.json({ ok: true, count: targetIds.length });
  }));

  // Match Templates CRUD
  const templatesCol = (gid) => db.collection("groups").doc(gid).collection("templates");
  router.get("/:groupId/templates", ...manager, wrap(async (req, res) => {
    const snap = await templatesCol(req.params.groupId).get();
    const templates = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    templates.sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || (a.name || "").localeCompare(b.name || ""));
    res.json(templates);
  }));

  router.post("/:groupId/templates", ...manager, wrap(async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!name) return res.status(400).json({ error: "INVALID_NAME" });

    const templateId = req.body.id || templatesCol(req.params.groupId).doc().id;
    const docRef = templatesCol(req.params.groupId).doc(templateId);

    // If set as default, unset any existing default in this group
    if (req.body.isDefault) {
      const allTemplates = await templatesCol(req.params.groupId).get();
      const batch = db.batch();
      allTemplates.docs.forEach((d) => {
        if (d.id !== templateId && d.data().isDefault) {
          batch.update(d.ref, { isDefault: false });
        }
      });
      await batch.commit();
    }

    const payload = {
      name,
      isDefault: Boolean(req.body.isDefault),
      venueName: typeof req.body.venueName === "string" ? req.body.venueName.trim() : "",
      totalAmount: Number(req.body.totalAmount) || 0,
      mapIframe: typeof req.body.mapIframe === "string" ? req.body.mapIframe.trim() : "",
      attendanceCloseHours: req.body.attendanceCloseHours !== undefined ? Number(req.body.attendanceCloseHours) : 12,
      attendanceReminderOnly: Boolean(req.body.attendanceReminderOnly),
      sufficientPlayerCount: req.body.sufficientPlayerCount ? Number(req.body.sufficientPlayerCount) : null,
      paidByMemberId: req.body.paidByMemberId || null,
      kickoffTime: typeof req.body.kickoffTime === "string" ? req.body.kickoffTime : "19:00",
      teamCount: req.body.teamCount === 3 ? 3 : 2,
      expenseItems: Array.isArray(req.body.expenseItems) ? req.body.expenseItems : [],
      teamsConfig: Array.isArray(req.body.teamsConfig) ? req.body.teamsConfig : null,
      schedule: req.body.schedule ? {
        enabled: Boolean(req.body.schedule.enabled),
        dayOfWeek: Number(req.body.schedule.dayOfWeek ?? 2),
        createHour: Number(req.body.schedule.createHour ?? 9),
        matchDayOfWeek: Number(req.body.schedule.matchDayOfWeek ?? 4),
        matchTime: req.body.schedule.matchTime || "19:00",
      } : null,
      updatedBy: req.uid,
      updatedAt: FieldValue.serverTimestamp(),
    };

    await docRef.set(payload, { merge: true });
    res.status(201).json({ id: templateId, ...payload });
  }));

  router.delete("/:groupId/templates/:templateId", ...manager, wrap(async (req, res) => {
    await templatesCol(req.params.groupId).doc(req.params.templateId).delete();
    res.json({ ok: true });
  }));

  // Automated Scheduled Attendance Settings
  const scheduleRef = (gid) => db.collection("groups").doc(gid).collection("settings").doc("schedule");
  router.get("/:groupId/settings/schedule", ...manager, wrap(async (req, res) => {
    const snap = await scheduleRef(req.params.groupId).get();
    const data = snap.exists ? snap.data() : {};
    res.json({
      exists: snap.exists,
      enabled: Boolean(data.enabled),
      dayOfWeek: data.dayOfWeek !== undefined ? Number(data.dayOfWeek) : 2, // Tuesday default
      createHour: data.createHour !== undefined ? Number(data.createHour) : 9, // 09:00 AM
      matchDayOfWeek: data.matchDayOfWeek !== undefined ? Number(data.matchDayOfWeek) : 4, // Thursday
      matchTime: data.matchTime || "19:00",
      templateId: data.templateId || null,
      lastTriggeredDate: data.lastTriggeredDate || null,
      lastCreatedMatchId: data.lastCreatedMatchId || null,
    });
  }));

  router.put("/:groupId/settings/schedule", ...manager, wrap(async (req, res) => {
    const { enabled, dayOfWeek, createHour, matchDayOfWeek, matchTime, templateId } = req.body;
    await scheduleRef(req.params.groupId).set({
      enabled: Boolean(enabled),
      dayOfWeek: Number(dayOfWeek ?? 2),
      createHour: Number(createHour ?? 9),
      matchDayOfWeek: Number(matchDayOfWeek ?? 4),
      matchTime: typeof matchTime === "string" ? matchTime : "19:00",
      templateId: templateId || null,
      updatedBy: req.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    res.json({ ok: true });
  }));

  router.delete("/:groupId/settings/schedule", ...manager, wrap(async (req, res) => {
    await scheduleRef(req.params.groupId).delete();
    res.json({ ok: true });
  }));

  router.post("/:groupId/settings/schedule/run-now", ...manager, wrap(async (req, res) => {
    const { createMatchFromTemplate, computeNextDateForDayOfWeek } = require("./scheduledMatches");
    const scheduleSnap = await scheduleRef(req.params.groupId).get();
    const schedule = scheduleSnap.exists ? scheduleSnap.data() : {};
    const templateId = req.body.templateId || schedule.templateId || null;
    // A template id in the request means that template's own schedule; otherwise the group schedule.
    const saved = req.body.templateId
      ? (await templatesCol(req.params.groupId).doc(req.body.templateId).get()).data()?.schedule
      : scheduleSnap.exists ? schedule : null;
    const matchDate = saved
      ? computeNextDateForDayOfWeek(Number(saved.matchDayOfWeek ?? 4), saved.matchTime || "19:00")
      : null;

    const result = await createMatchFromTemplate({
      db,
      FieldValue,
      groupId: req.params.groupId,
      templateId,
      creatorUid: req.uid,
      matchDate,
    });

    if (typeof onMatchOpened === "function") {
      onMatchOpened({
        groupId: req.params.groupId,
        matchId: result.matchId,
        match: result.matchData,
        groupData: req.group,
      }).catch((err) => console.error("[groupRoutes] run-now notify failed:", err?.message || err));
    }

    res.status(201).json({ ok: true, matchId: result.matchId, date: result.date });
  }));

  router.post("/:groupId/elo/sync", ...manager, wrap(async (req, res) => {
    const { runMigration } = require("../scripts/migrate-elo");
    const result = await runMigration({ groupId: req.params.groupId, apply: true });
    res.json({ ok: true, totalMatches: result.totalMatches, activeMembers: result.rankings.length });
  }));

  // --- Access Control Settings (gradual login enforcement per group) ---
  router.get("/:groupId/settings/access", ...manager, wrap(async (req, res) => {
    res.json({
      requireLoginForActions: Boolean(req.group.requireLoginForActions),
    });
  }));

  router.put("/:groupId/settings/access", ...manager, wrap(async (req, res) => {
    const requireLoginForActions = Boolean(req.body?.requireLoginForActions);
    await db.collection("groups").doc(req.params.groupId).update({
      requireLoginForActions,
      updatedBy: req.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
    res.json({ ok: true, requireLoginForActions });
  }));

  // --- Delegated Member Account & Invite Management (Group Manager / Owner) ---
  router.get("/:groupId/member-accounts", ...manager, wrap(async (req, res) => {
    const gid = req.params.groupId;
    const membersSnap = await db.collection("members").where("groupId", "==", gid).get();
    const uids = [...new Set(membersSnap.docs.map((d) => d.data().accountUid).filter(Boolean))];
    const accMap = new Map();
    if (uids.length > 0) {
      const accSnaps = await db.getAll(...uids.map((uid) => db.collection("platformAccounts").doc(uid)));
      accSnaps.forEach((s) => {
        if (s.exists) accMap.set(s.id, s.data());
      });
    }
    const items = membersSnap.docs.map((d) => {
      const m = d.data();
      const acc = m.accountUid ? accMap.get(m.accountUid) || null : null;
      return {
        memberId: d.id,
        name: m.name || "",
        accountUid: m.accountUid || null,
        username: acc?.username || null,
        displayName: acc?.displayName || null,
        role: acc?.role || null,
        accountStatus: deriveMemberAccountStatus(acc),
        suggestedUsername: suggestUsername(m.name || ""),
      };
    });
    res.json({ items });
  }));

  router.get("/:groupId/accounts-search", ...manager, wrap(async (req, res) => {
    const q = typeof req.query?.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const gid = req.params.groupId;
    const [accSnap, groupMembersSnap] = await Promise.all([
      db.collection("platformAccounts").where("status", "==", "active").get(),
      db.collection("members").where("groupId", "==", gid).get(),
    ]);
    const linkedInGroup = new Map();
    groupMembersSnap.docs.forEach((d) => {
      const uid = d.data().accountUid;
      if (uid) linkedInGroup.set(uid, d.id);
    });
    const matches = accSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          uid: d.id,
          username: data.username || null,
          displayName: data.displayName || data.username || "",
          role: data.role || "member",
          linkedMemberIdInGroup: linkedInGroup.get(d.id) || null,
          _search: `${data.username || ""} ${data.displayName || ""} ${data.email || ""}`.toLowerCase(),
        };
      })
      .filter((a) => !q || a._search.includes(q))
      .slice(0, 30)
      .map(({ _search, ...rest }) => rest);
    res.json({ items: matches });
  }));

  router.post("/:groupId/members/:memberId/create-account", ...manager, wrap(async (req, res) => {
    const created = await createMemberAccountForMember({
      db,
      auth,
      FieldValue,
      groupId: req.params.groupId,
      memberId: req.params.memberId,
      username: req.body?.username,
      displayName: req.body?.displayName,
      createdBy: req.uid,
    });
    res.status(201).json(created);
  }));

  router.post("/:groupId/members/:memberId/link-account", ...manager, wrap(async (req, res) => {
    const result = await linkExistingAccountToMember({
      db,
      FieldValue,
      groupId: req.params.groupId,
      memberId: req.params.memberId,
      targetUid: req.body?.accountUid,
      updatedBy: req.uid,
    });
    res.json(result);
  }));

  router.delete("/:groupId/members/:memberId/unlink-account", ...manager, wrap(async (req, res) => {
    const result = await unlinkAccountFromMember({
      db,
      FieldValue,
      groupId: req.params.groupId,
      memberId: req.params.memberId,
      updatedBy: req.uid,
    });
    res.json(result);
  }));

  router.post("/:groupId/members/:memberId/reset-password", ...manager, wrap(async (req, res) => {
    const callerIsPlatformOwner = await isPlatformOwnerUid(req.uid);
    const result = await resetMemberAccountPassword({
      db,
      auth,
      FieldValue,
      groupId: req.params.groupId,
      memberId: req.params.memberId,
      callerRole: callerIsPlatformOwner ? "owner" : "user",
      resetBy: req.uid,
    });
    res.json(result);
  }));

  router.post("/:groupId/members/:memberId/invite", ...manager, wrap(async (req, res) => {
    const originHeader = req.get("origin");
    const webBaseUrl = env.PUBLIC_WEB_URL || (originHeader && /^https?:\/\//.test(originHeader) ? originHeader : null);
    const result = await createMemberInvite({
      db,
      FieldValue,
      groupId: req.params.groupId,
      memberId: req.params.memberId,
      createdBy: req.uid,
      webBaseUrl,
    });
    res.status(201).json(result);
  }));

  // --- Shared Group Join Link (Manager / Owner) ---
  router.get("/:groupId/join-link", ...manager, wrap(async (req, res) => {
    res.json(await getGroupJoinLinkStatus({ db, groupId: req.params.groupId }));
  }));

  router.post("/:groupId/join-link", ...manager, wrap(async (req, res) => {
    const originHeader = req.get("origin");
    const webBaseUrl = env.PUBLIC_WEB_URL || (originHeader && /^https?:\/\//.test(originHeader) ? originHeader : null);
    const result = await createGroupJoinLink({
      db,
      FieldValue,
      groupId: req.params.groupId,
      createdBy: req.uid,
      webBaseUrl,
    });
    res.status(201).json(result);
  }));

  router.delete("/:groupId/join-link", ...manager, wrap(async (req, res) => {
    res.json(await revokeGroupJoinLink({ db, FieldValue, groupId: req.params.groupId, revokedBy: req.uid }));
  }));

  return router;
}
module.exports = { createGroupRouter };
