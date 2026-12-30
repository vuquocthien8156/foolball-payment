const express = require("express");
const { createAuthMiddleware } = require("./auth");
const { groupIdOf, groupKindOf, isTestGroup } = require("./groups");
const { pickPayout, normalizePayoutInput } = require("./settlement");
const {
  httpError,
  isValidPassword,
  isValidName,
  sanitizeAccountForClient,
  changeAccountUsername,
  getInviteInfo,
  acceptInvite,
  getGroupJoinInfo,
  acceptGroupJoin,
} = require("./accountService");

function toIso(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000).toISOString();
  if (typeof value._seconds === "number") return new Date(value._seconds * 1000).toISOString();
  if (typeof value === "string") return value;
  return null;
}

function createAccountRouter({ db, auth, FieldValue }) {
  const router = express.Router();
  const { requireUser, optionalUser, requireAccount, requirePasswordChanged } = createAuthMiddleware({ db, auth });
  const active = [requireUser, requireAccount, requirePasswordChanged];

  const route = (handler) => async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (err) {
      if (err?.status) return res.status(err.status).json(err.payload || { error: err.message });
      console.error("Account route error:", err);
      res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  };

  // --- Public Invite Endpoints ---
  router.get("/invites/:token", route((req) => getInviteInfo({ db, token: req.params.token })));

  router.post("/invites/:token/accept", optionalUser, route((req) => {
    const { mode = "create", username, password, displayName } = req.body || {};
    return acceptInvite({
      db,
      auth,
      FieldValue,
      token: req.params.token,
      mode,
      username,
      password,
      displayName,
      callerUid: req.uid,
    });
  }));

  // --- Shared Group Join Link Endpoints ---
  router.get("/join/:token", route((req) => getGroupJoinInfo({ db, token: req.params.token })));

  router.post("/join/:token/accept", optionalUser, route((req) => {
    const { memberId, mode = "create", username, password, displayName } = req.body || {};
    return acceptGroupJoin({
      db,
      auth,
      FieldValue,
      token: req.params.token,
      memberId,
      mode,
      username,
      password,
      displayName,
      callerUid: req.uid,
    });
  }));

  // --- Current User Account ---
  router.get("/me", requireUser, requireAccount, route(async (req) => {
    return sanitizeAccountForClient(req.uid, req.platform);
  }));

  router.post("/me/first-password", requireUser, requireAccount, route(async (req) => {
    const { newPassword } = req.body || {};
    if (!isValidPassword(newPassword)) throw httpError(400, "INVALID_PASSWORD");
    await auth.updateUser(req.uid, { password: newPassword });
    await db.collection("platformAccounts").doc(req.uid).update({
      mustChangePassword: false,
      passwordChangedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true };
  }));

  router.patch("/me", ...active, route(async (req) => {
    const { displayName, avatarUrl, phone, username } = req.body || {};
    const updates = {};
    if (displayName !== undefined) {
      if (!isValidName(displayName)) throw httpError(400, "INVALID_NAME");
      updates.displayName = displayName.trim();
    }
    if (avatarUrl !== undefined) {
      if (avatarUrl !== null && typeof avatarUrl !== "string") throw httpError(400, "INVALID_AVATAR");
      updates.avatarUrl = avatarUrl ? avatarUrl.trim().slice(0, 500) : null;
    }
    if (phone !== undefined) {
      if (phone !== null && typeof phone !== "string") throw httpError(400, "INVALID_PHONE");
      updates.phone = phone ? phone.trim().slice(0, 30) : null;
    }

    let usernameResult = null;
    if (username !== undefined) {
      usernameResult = await changeAccountUsername({ db, auth, FieldValue, uid: req.uid, newUsername: username });
    }

    if (Object.keys(updates).length > 0) {
      updates.updatedAt = FieldValue.serverTimestamp();
      await db.collection("platformAccounts").doc(req.uid).update(updates);
      if (updates.displayName) {
        try { await auth.updateUser(req.uid, { displayName: updates.displayName }); } catch {}
      }
      // Keep linked members' fallback accountAvatarUrl in sync without overriding custom group avatars.
      if (avatarUrl !== undefined) {
        const linkedSnap = await db.collection("members").where("accountUid", "==", req.uid).get();
        if (!linkedSnap.empty) {
          const batch = db.batch();
          const syncedAvatar = updates.avatarUrl || FieldValue.delete();
          linkedSnap.docs.forEach((d) => {
            batch.update(d.ref, {
              accountAvatarUrl: syncedAvatar,
              updatedAt: FieldValue.serverTimestamp(),
            });
          });
          await batch.commit();
        }
      }
    }

    const fresh = await db.collection("platformAccounts").doc(req.uid).get();
    return {
      ...sanitizeAccountForClient(req.uid, fresh.exists ? fresh.data() : req.platform),
      ...(usernameResult ? { usernameChanged: usernameResult.changed, authEmailUpdated: usernameResult.authEmailUpdated } : {}),
    };
  }));

  // Payout bank account for any logged-in account (including role: "member")
  router.get("/me/payout", ...active, route(async (req) => {
    const snap = await db.collection("platformAccounts").doc(req.uid).get();
    return pickPayout(snap.exists ? snap.data().payout : null);
  }));

  router.put("/me/payout", ...active, route(async (req) => {
    const payout = normalizePayoutInput(req.body);
    if (payout.accountNumber && !/^[0-9A-Za-z]{4,30}$/.test(payout.accountNumber)) {
      throw httpError(400, "INVALID_ACCOUNT_NUMBER");
    }
    await db.collection("platformAccounts").doc(req.uid).set({
      payout: { ...payout, updatedAt: FieldValue.serverTimestamp() },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { ok: true, payout };
  }));

  // Unified groups list: managed groups + linked member groups
  router.get("/me/groups", ...active, route(async (req) => {
    const isSuperAdmin = req.platform.role === "owner";
    const [membersSnap, groupMembersSnap, ownedSnap, allGroupsSnap] = await Promise.all([
      db.collection("members").where("accountUid", "==", req.uid).get(),
      db.collection("groupMembers").where("uid", "==", req.uid).get(),
      db.collection("groups").where("ownerUid", "==", req.uid).get(),
      isSuperAdmin ? db.collection("groups").get() : Promise.resolve(null),
    ]);

    const linkedByGroup = new Map();
    membersSnap.docs.forEach((d) => {
      const data = d.data();
      linkedByGroup.set(groupIdOf(data), { id: d.id, ...data });
    });

    const roleByGroup = new Map();
    groupMembersSnap.docs.forEach((d) => {
      const data = d.data();
      if (["manager", "admin"].includes(data.role)) roleByGroup.set(data.groupId, data.role);
    });
    ownedSnap.docs.forEach((d) => roleByGroup.set(d.id, "owner"));

    const groupIds = new Set([...linkedByGroup.keys(), ...roleByGroup.keys()]);
    const groupDocsMap = new Map();

    if (allGroupsSnap) {
      allGroupsSnap.docs.forEach((d) => {
        if (d.exists && d.data().status !== "deleted") {
          groupIds.add(d.id);
          groupDocsMap.set(d.id, d.data());
        }
      });
    } else if (groupIds.size > 0) {
      const refs = [...groupIds].map((id) => db.collection("groups").doc(id));
      const docs = await db.getAll(...refs);
      docs.forEach((d) => {
        if (d.exists && d.data().status !== "deleted") groupDocsMap.set(d.id, d.data());
      });
    }

    const result = [];
    for (const gid of groupIds) {
      const gData = groupDocsMap.get(gid);
      if (!gData) continue;
      const member = linkedByGroup.get(gid) || null;
      const staffRole = isSuperAdmin ? (gData.ownerUid === req.uid ? "owner" : "super_admin") : (roleByGroup.get(gid) || null);
      const canManage = isSuperAdmin || ["owner", "manager", "admin"].includes(staffRole);
      result.push({
        groupId: gid,
        id: gid,
        name: gData.name || gid,
        kind: groupKindOf(gData),
        sport: gData.sport || null,
        status: gData.status || "active",
        isTest: isTestGroup(gData),
        requireLoginForActions: Boolean(gData.requireLoginForActions),
        role: staffRole || "member",
        canManage,
        memberId: member ? member.id : null,
        memberName: member ? (member.name || "") : null,
        memberNickname: member ? (member.nickname || "") : null,
        memberAvatarUrl: member ? (member.avatarUrl || null) : null,
        effectiveMemberAvatarUrl: member ? (member.avatarUrl || req.platform?.avatarUrl || null) : null,
      });
    }

    result.sort((a, b) => a.name.localeCompare(b.name, "vi"));
    return result;
  }));

  // Member edits own linked profile inside a group (nickname / avatarUrl only)
  router.patch("/me/members/:memberId", ...active, route(async (req) => {
    const memberRef = db.collection("members").doc(req.params.memberId);
    const snap = await memberRef.get();
    if (!snap.exists) throw httpError(404, "MEMBER_NOT_FOUND");
    if (snap.data().accountUid !== req.uid) throw httpError(403, "FORBIDDEN");

    const { nickname, avatarUrl } = req.body || {};
    const updates = {};
    if (nickname !== undefined) {
      if (nickname !== null && typeof nickname !== "string") throw httpError(400, "INVALID_NICKNAME");
      updates.nickname = nickname ? nickname.trim().slice(0, 60) : "";
    }
    if (avatarUrl !== undefined) {
      if (avatarUrl !== null && typeof avatarUrl !== "string") throw httpError(400, "INVALID_AVATAR");
      updates.avatarUrl = avatarUrl ? avatarUrl.trim().slice(0, 500) : null;
    }
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = FieldValue.serverTimestamp();
      await memberRef.update(updates);
    }
    const fresh = await memberRef.get();
    return { id: fresh.id, groupId: groupIdOf(fresh.data()), nickname: fresh.data().nickname || "", avatarUrl: fresh.data().avatarUrl || null };
  }));

  // Cross-group pending sports debts for caller
  router.get("/me/debts", ...active, route(async (req) => {
    const membersSnap = await db.collection("members").where("accountUid", "==", req.uid).get();
    const memberIds = membersSnap.docs.map((d) => d.id);
    if (memberIds.length === 0) return { totalPendingVnd: 0, items: [] };

    const groupNames = new Map();
    const gIds = [...new Set(membersSnap.docs.map((d) => groupIdOf(d.data())))];
    if (gIds.length > 0) {
      const gDocs = await db.getAll(...gIds.map((id) => db.collection("groups").doc(id)));
      gDocs.forEach((d) => { if (d.exists) groupNames.set(d.id, d.data().name || d.id); });
    }

    const items = [];
    for (let i = 0; i < memberIds.length; i += 30) {
      const chunk = memberIds.slice(i, i + 30);
      const sharesSnap = await db.collectionGroup("shares").where("memberId", "in", chunk).where("status", "==", "PENDING").get();
      for (const sDoc of sharesSnap.docs) {
        const s = sDoc.data();
        const parts = sDoc.ref.path.split("/");
        if (parts[0] !== "matches" || parts.length < 4) continue;
        const gid = groupIdOf(s);
        items.push({
          id: `${parts[1]}:${sDoc.id}`,
          groupId: gid,
          groupName: groupNames.get(gid) || gid,
          matchId: parts[1],
          memberId: s.memberId,
          amountVnd: Math.round(Number(s.amount) || 0),
          sharePath: sDoc.ref.path,
        });
      }
    }

    const matchIds = [...new Set(items.map((it) => it.matchId))];
    if (matchIds.length > 0) {
      const mDocs = await db.getAll(...matchIds.map((id) => db.collection("matches").doc(id)));
      const mMap = new Map(mDocs.filter((d) => d.exists).map((d) => [d.id, d.data()]));
      items.forEach((it) => {
        const m = mMap.get(it.matchId);
        it.dateIso = m ? toIso(m.date) : null;
        it.title = m?.title || null;
        it.matchStatus = m?.status || null;
      });
    }

    const activeItems = items.filter((it) => it.matchStatus === "PUBLISHED");
    activeItems.sort((a, b) => (b.dateIso || "").localeCompare(a.dateIso || ""));
    const totalPendingVnd = activeItems.reduce((sum, it) => sum + it.amountVnd, 0);
    return { totalPendingVnd, items: activeItems };
  }));

  // Cross-group personal shared_bills allocations (only caller's own share)
  router.get("/me/bills", ...active, route(async (req) => {
    const membersSnap = await db.collection("members").where("accountUid", "==", req.uid).get();
    const sharedMemberDocs = membersSnap.docs;
    if (sharedMemberDocs.length === 0) return { totalUnpaidVnd: 0, items: [] };

    const memberIdsByGroup = new Map();
    sharedMemberDocs.forEach((d) => {
      const gid = groupIdOf(d.data());
      if (!memberIdsByGroup.has(gid)) memberIdsByGroup.set(gid, new Set());
      memberIdsByGroup.get(gid).add(d.id);
    });

    const items = [];
    for (const [gid, memSet] of memberIdsByGroup.entries()) {
      const gSnap = await db.collection("groups").doc(gid).get();
      if (!gSnap.exists || gSnap.data().status !== "active" || groupKindOf(gSnap.data()) !== "shared_bills") continue;
      const gName = gSnap.data().name || gid;
      const billsSnap = await db.collection(`groups/${gid}/bills`).limit(100).get();
      for (const bDoc of billsSnap.docs) {
        const bill = bDoc.data();
        const allocSnap = await bDoc.ref.collection("allocations").get();
        for (const aDoc of allocSnap.docs) {
          const a = aDoc.data();
          if (!memSet.has(a.memberId)) continue;
          const isPaidOnBehalf = Boolean(a.paidByAccountUid && a.paidByAccountUid !== req.uid);
          items.push({
            id: `${gid}:${bDoc.id}:${aDoc.id}`,
            groupId: gid,
            groupName: gName,
            billId: bDoc.id,
            title: bill.title || "Khoản thu",
            billingDate: bill.billingDate || null,
            dueDate: bill.dueDate || null,
            memberId: a.memberId,
            amountVnd: Math.round(Number(a.amountVnd) || 0),
            state: a.state || "unpaid",
            paidAt: toIso(a.paidAt),
            paidByAccountUid: a.paidByAccountUid || null,
            paidByMemberId: a.paidByMemberId || null,
            paidByName: a.paidByName || null,
            isPaidOnBehalf,
          });
        }
      }
    }

    items.sort((a, b) => (b.billingDate || b.dueDate || "").localeCompare(a.billingDate || a.dueDate || ""));
    const totalUnpaidVnd = items.filter((it) => it.state === "unpaid").reduce((sum, it) => sum + it.amountVnd, 0);
    return { totalUnpaidVnd, items };
  }));

  // Dual-audit payment history aggregated by accountUid (self, paid for others, paid by others)
  router.get("/me/payment-history", ...active, route(async (req) => {
    const membersSnap = await db.collection("members").where("accountUid", "==", req.uid).get();
    const myMemberIds = new Set(membersSnap.docs.map((d) => d.id));
    const memberInfoMap = new Map(membersSnap.docs.map((d) => [d.id, d.data()]));

    const groupIds = new Set(membersSnap.docs.map((d) => groupIdOf(d.data())));
    const groupNames = new Map();
    if (groupIds.size > 0) {
      const gDocs = await db.getAll(...[...groupIds].map((id) => db.collection("groups").doc(id)));
      gDocs.forEach((d) => { if (d.exists) groupNames.set(d.id, d.data().name || d.id); });
    }

    const items = [];
    const seen = new Set();

    const addItem = (entry) => {
      if (seen.has(entry.id)) return;
      seen.add(entry.id);
      items.push(entry);
    };

    // 1. Sports shares where caller is beneficiary OR actual payer
    if (myMemberIds.size > 0) {
      const myList = [...myMemberIds];
      for (let i = 0; i < myList.length; i += 30) {
        const chunk = myList.slice(i, i + 30);
        const snap = await db.collectionGroup("shares").where("memberId", "in", chunk).where("status", "==", "PAID").get();
        for (const sDoc of snap.docs) {
          const s = sDoc.data();
          const parts = sDoc.ref.path.split("/");
          if (parts[0] !== "matches" || parts.length < 4) continue;
          const gid = groupIdOf(s);
          const paidByOther = Boolean(s.paidByAccountUid && s.paidByAccountUid !== req.uid);
          addItem({
            id: `match:${parts[1]}:${sDoc.id}`,
            source: "match",
            groupId: gid,
            groupName: groupNames.get(gid) || gid,
            memberId: s.memberId,
            memberName: memberInfoMap.get(s.memberId)?.name || s.memberName || "",
            amountVnd: Math.round(Number(s.amount) || 0),
            paidAt: toIso(s.paidAt),
            method: s.paidMethod || s.channel || "MANUAL",
            orderCode: s.payosOrderCode != null ? String(s.payosOrderCode) : null,
            paidByAccountUid: s.paidByAccountUid || null,
            paidByName: s.paidByName || null,
            direction: paidByOther ? "paid_for_me" : "self",
          });
        }
      }
    }

    const paidByMeSharesSnap = await db.collectionGroup("shares")
      .where("paidByAccountUid", "==", req.uid)
      .get();
    for (const sDoc of paidByMeSharesSnap.docs) {
      const s = sDoc.data();
      if (s.status !== "PAID") continue;
      const parts = sDoc.ref.path.split("/");
      if (parts[0] !== "matches" || parts.length < 4) continue;
      if (myMemberIds.has(s.memberId)) continue;
      const gid = groupIdOf(s);
      if (!groupNames.has(gid)) {
        const gSnap = await db.collection("groups").doc(gid).get();
        groupNames.set(gid, gSnap.exists ? (gSnap.data().name || gid) : gid);
      }
      addItem({
        id: `match:${parts[1]}:${sDoc.id}`,
        source: "match",
        groupId: gid,
        groupName: groupNames.get(gid) || gid,
        memberId: s.memberId,
        memberName: s.memberName || "",
        amountVnd: Math.round(Number(s.amount) || 0),
        paidAt: toIso(s.paidAt),
        method: s.paidMethod || s.channel || "PAYOS",
        orderCode: s.payosOrderCode != null ? String(s.payosOrderCode) : null,
        paidByAccountUid: req.uid,
        paidByName: req.platform.displayName || req.platform.username || null,
        direction: "paid_for_other",
      });
    }

    // 2. Shared bills paid by caller (for self or others) or paid for caller
    const billRequestsSnap = await db.collection("paymentRequests")
      .where("paidByAccountUid", "==", req.uid)
      .get();
    for (const rDoc of billRequestsSnap.docs) {
      const r = rDoc.data();
      if (r.status !== "PAID") continue;
      if (r.kind !== "shared_bills" && !Array.isArray(r.billAllocations)) continue;
      const gid = r.groupId;
      if (!groupNames.has(gid)) {
        const gSnap = await db.collection("groups").doc(gid).get();
        groupNames.set(gid, gSnap.exists ? (gSnap.data().name || gid) : gid);
      }
      const isForOthers = Array.isArray(r.memberIds)
        ? r.memberIds.some((id) => !myMemberIds.has(id))
        : (r.memberId && !myMemberIds.has(r.memberId));
      addItem({
        id: `billreq:${rDoc.id}`,
        source: "bill",
        groupId: gid,
        groupName: groupNames.get(gid) || gid,
        memberId: r.memberId || null,
        memberName: r.beneficiaryNames || "",
        amountVnd: Math.round(Number(r.totalAmount) || 0),
        paidAt: toIso(r.paidAt) || toIso(r.createdAt),
        method: "PAYOS",
        orderCode: String(r.orderCode || rDoc.id),
        paidByAccountUid: req.uid,
        paidByName: r.paidByName || req.platform.displayName || null,
        direction: isForOthers ? "paid_for_other" : "self",
      });
    }

    // Also include shared_bills allocations where caller is beneficiary & paid by someone else
    for (const gid of groupIds) {
      const gSnap = await db.collection("groups").doc(gid).get();
      if (!gSnap.exists || groupKindOf(gSnap.data()) !== "shared_bills") continue;
      const billsSnap = await db.collection(`groups/${gid}/bills`).limit(100).get();
      for (const bDoc of billsSnap.docs) {
        const bill = bDoc.data();
        const allocSnap = await bDoc.ref.collection("allocations").get();
        for (const aDoc of allocSnap.docs) {
          const a = aDoc.data();
          if (!myMemberIds.has(a.memberId)) continue;
          if (!["paid", "covered_by_payer"].includes(a.state)) continue;
          const paidByOther = Boolean(a.paidByAccountUid && a.paidByAccountUid !== req.uid);
          if (!paidByOther && a.payosOrderCode && seen.has(`billreq:${a.payosOrderCode}`)) continue;
          addItem({
            id: `billalloc:${gid}:${bDoc.id}:${aDoc.id}`,
            source: "bill",
            groupId: gid,
            groupName: groupNames.get(gid) || gid,
            memberId: a.memberId,
            memberName: a.name || memberInfoMap.get(a.memberId)?.name || "",
            title: bill.title || "Khoản thu",
            amountVnd: Math.round(Number(a.amountVnd) || 0),
            paidAt: toIso(a.paidAt),
            method: a.channel || (a.state === "covered_by_payer" ? "SYSTEM_AUTO" : "MANUAL"),
            orderCode: a.payosOrderCode != null ? String(a.payosOrderCode) : null,
            paidByAccountUid: a.paidByAccountUid || null,
            paidByName: a.paidByName || null,
            direction: paidByOther ? "paid_for_me" : "self",
          });
        }
      }
    }

    items.sort((a, b) => (b.paidAt || "").localeCompare(a.paidAt || ""));
    return {
      summary: {
        selfTotalVnd: items.filter((i) => i.direction === "self").reduce((s, i) => s + i.amountVnd, 0),
        paidForOthersTotalVnd: items.filter((i) => i.direction === "paid_for_other").reduce((s, i) => s + i.amountVnd, 0),
        paidForMeTotalVnd: items.filter((i) => i.direction === "paid_for_me").reduce((s, i) => s + i.amountVnd, 0),
        count: items.length,
      },
      items,
    };
  }));

  return router;
}

module.exports = { createAccountRouter };
