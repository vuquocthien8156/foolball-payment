const express = require("express");
const { randomInt } = require("node:crypto");
const { makeGroupId, isValidSport, isValidGroupId, groupKindOf, isValidGroupKind, groupIdOf, isTestGroup, DEFAULT_GROUP_ID } = require("./groups");
const { createAuthMiddleware } = require("./auth");
const validPassword = (value) => typeof value === "string" && value.length >= 8 && value.length <= 128;
const validName = (value) => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 60;
const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(() => res.status(500).json({ error: "INTERNAL_ERROR" }));
const {
  getMatchGrossAmount, computeNetPayout, computeMatchSettlement, summarizeMatchShares,
  buildOwnerReconciliation, loadOwnerUids, pickPayout, normalizePayoutInput,
  createPayoutResolver, settlementRef, ledgerCol, applyBankDelta,
} = require("./settlement");
function createPlatformRouter({ db, auth, FieldValue }) {
  const router = express.Router();
  const { requireUser, requireStaff, requirePasswordChanged, requireOwner, requireGroupRole } = createAuthMiddleware({ db, auth });
  const requirePlatform = [requireStaff, requirePasswordChanged];
  router.use(requireUser);
  router.get("/me", requirePlatform, (req, res) => {
    const { email, displayName, role, status } = req.platform;
    res.json({ uid: req.uid, email, displayName, role, status });
  });
  // Refund (payout) bank account belongs to the platform account, not the group:
  // one person can front money in many groups.
  router.get("/me/payout", requirePlatform, wrap(async (req, res) => {
    const snap = await db.collection("platformAccounts").doc(req.uid).get();
    res.json(pickPayout(snap.exists ? snap.data().payout : null));
  }));
  router.put("/me/payout", requirePlatform, wrap(async (req, res) => {
    const payout = normalizePayoutInput(req.body);
    if (payout.accountNumber && !/^[0-9A-Za-z]{4,30}$/.test(payout.accountNumber)) return res.status(400).json({ error: "INVALID_ACCOUNT_NUMBER" });
    await db.collection("platformAccounts").doc(req.uid).set({
      payout: { ...payout, updatedAt: FieldValue.serverTimestamp() },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    res.json({ ok: true, payout });
  }));
  router.get("/accounts", requireOwner, wrap(async (_, res) => {
    const snapshot = await db.collection("platformAccounts").get();
    const accounts = snapshot.docs.map((doc) => ({ ...doc.data(), uid: doc.id }));
    const millis = (value) => value?.toMillis ? value.toMillis() : Number(value || 0);
    accounts.sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
    res.json(accounts);
  }));
  router.post("/accounts", requireOwner, wrap(async (req, res) => {
    const { email, displayName, password, role } = req.body;
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validName(displayName) || !validPassword(password)) return res.status(400).json({ error: "INVALID_ACCOUNT" });
    const accountRole = role === "owner" ? "owner" : "user";
    let user;
    try { user = await auth.createUser({ email, displayName: displayName.trim(), password }); }
    catch (error) {
      if (error.code === "auth/email-already-exists") return res.status(409).json({ error: "EMAIL_EXISTS" });
      return res.status(500).json({ error: "PROVISION_FAILED" });
    }
    try {
      await db.collection("platformAccounts").doc(user.uid).set({ email, displayName: displayName.trim(), role: accountRole, status: "active", createdBy: req.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    } catch {
      try { await auth.deleteUser(user.uid); } catch { console.error("Account provisioning rollback failed"); }
      return res.status(500).json({ error: "PROVISION_FAILED" });
    }
    res.status(201).json({ uid: user.uid, email, role: accountRole });
  }));
  router.patch("/accounts/:uid", requireOwner, wrap(async (req, res) => {
    const ref = db.collection("platformAccounts").doc(req.params.uid);
    const snapshot = await ref.get();
    if (!snapshot.exists) return res.status(404).json({ error: "NOT_FOUND" });
    if ((snapshot.data().role === "owner" && req.params.uid !== req.uid) || (req.params.uid === req.uid && req.body.status !== undefined)) return res.status(409).json({ error: "CANNOT_CHANGE_OWNER" });
    const { status, displayName, role } = req.body;
    if ((status !== undefined && !["active", "disabled"].includes(status)) || (displayName !== undefined && !validName(displayName)) || (role !== undefined && !["user", "owner"].includes(role))) return res.status(400).json({ error: "INVALID_ACCOUNT" });
    await ref.update({
      ...(status !== undefined ? { status } : {}),
      ...(displayName !== undefined ? { displayName: displayName.trim() } : {}),
      ...(role !== undefined ? { role } : {}),
      updatedAt: FieldValue.serverTimestamp()
    });
    if (displayName !== undefined) {
      try {
        await auth.updateUser(req.params.uid, { displayName: displayName.trim() });
      } catch (err) {
        console.warn("Could not sync auth displayName:", err.message);
      }
    }
    if (status === "disabled") await auth.revokeRefreshTokens(req.params.uid);
    res.json({ uid: req.params.uid });
  }));
  router.post("/accounts/:uid/password", requireOwner, wrap(async (req, res) => {
    if (!validPassword(req.body.password)) return res.status(400).json({ error: "INVALID_PASSWORD" });
    if (!(await db.collection("platformAccounts").doc(req.params.uid).get()).exists) return res.status(404).json({ error: "NOT_FOUND" });
    await auth.updateUser(req.params.uid, { password: req.body.password });
    await auth.revokeRefreshTokens(req.params.uid);
    res.status(204).send();
  }));
  router.get("/groups", requirePlatform, wrap(async (req, res) => {
    let documents = [], memberships = [];
    if (req.platform.role === "owner") {
      documents = (await db.collection("groups").get()).docs;
    } else {
      memberships = (await db.collection("groupMembers").where("uid", "==", req.uid).get()).docs.map((doc) => doc.data());
      const ownedDocs = (await db.collection("groups").where("ownerUid", "==", req.uid).get()).docs;
      const memberRefs = memberships.map((member) => db.collection("groups").doc(member.groupId));
      const memberDocs = memberRefs.length ? await db.getAll(...memberRefs) : [];
      const map = new Map();
      ownedDocs.forEach((d) => map.set(d.id, d));
      memberDocs.forEach((d) => { if (d.exists) map.set(d.id, d); });
      documents = Array.from(map.values());
    }
    const activeDocs = documents.filter((doc) => doc.exists && doc.data().status !== "deleted");

    // Pre-fetch missing owner platformAccounts
    const missingOwnerUids = new Set();
    activeDocs.forEach((doc) => {
      const data = doc.data();
      const ownerUid = data.ownerUid || data.createdBy;
      if (ownerUid && (!data.ownerDisplayName || !data.ownerEmail)) {
        missingOwnerUids.add(ownerUid);
      }
    });

    const accountsMap = new Map();
    if (missingOwnerUids.size > 0) {
      const accountDocs = await Promise.all(
        Array.from(missingOwnerUids).map((uid) => db.collection("platformAccounts").doc(uid).get())
      );
      accountDocs.forEach((accDoc) => {
        if (accDoc.exists) accountsMap.set(accDoc.id, accDoc.data());
      });
    }

    const groups = activeDocs.map((doc) => {
      const data = doc.data();
      const ownerUid = data.ownerUid || data.createdBy || null;
      let ownerDisplayName = data.ownerDisplayName || null;
      let ownerEmail = data.ownerEmail || null;

      if ((!ownerDisplayName || !ownerEmail) && ownerUid && accountsMap.has(ownerUid)) {
        const acc = accountsMap.get(ownerUid);
        ownerDisplayName = ownerDisplayName || acc.displayName || acc.email || null;
        ownerEmail = ownerEmail || acc.email || null;
      }

      const isSuperAdmin = req.platform.role === "owner";
      const isOwner = data.ownerUid === req.uid;
      let role = "manager";
      if (isSuperAdmin && !isOwner) {
        role = "super_admin";
      } else if (isOwner || isSuperAdmin) {
        role = "owner";
      } else {
        const m = memberships.find((mb) => mb.groupId === doc.id);
        role = m?.role || "manager";
      }

      return {
        id: doc.id,
        name: data.name,
        sport: data.sport,
        kind: groupKindOf(data),
        status: data.status,
        isTest: Boolean(data.isTest),
        ownerUid,
        ownerDisplayName: ownerDisplayName || ownerEmail || (ownerUid ? "Chủ nhóm" : "Hệ thống"),
        ownerEmail: ownerEmail || null,
        role,
        isSuperAdmin,
        isOwner,
      };
    });
    groups.sort((a, b) => a.name.localeCompare(b.name));
    res.json(groups);
  }));

  router.post("/groups", requirePlatform, wrap(async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: "INVALID_NAME" });
    const kind = req.body.kind ?? "sports";
    if (!isValidGroupKind(kind)) return res.status(400).json({ error: "INVALID_GROUP_KIND" });
    if (kind === "sports" && !isValidSport(req.body.sport)) return res.status(400).json({ error: "INVALID_SPORT" });
    const isTest = Boolean(req.body.isTest);
    const groupType = { kind, ...(kind === "sports" ? { sport: req.body.sport } : {}) };

    const rawSlug = typeof req.body.id === "string" ? req.body.id.trim().toLowerCase() : (typeof req.body.slug === "string" ? req.body.slug.trim().toLowerCase() : null);
    if (rawSlug) {
      if (!isValidGroupId(rawSlug) || ["admin", "public", "platform", "api", "login"].includes(rawSlug)) {
        return res.status(400).json({ error: "INVALID_GROUP_ID" });
      }
      const ref = db.collection("groups").doc(rawSlug);
      const existing = await ref.get();
      if (existing.exists) return res.status(409).json({ error: "GROUP_ID_EXISTS" });

      const timestamps = { createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      const created = await db.runTransaction(async (transaction) => {
        if ((await transaction.get(ref)).exists) return false;
        transaction.set(ref, {
          name,
          ...groupType,
          isTest,
          ownerUid: req.uid,
          ownerEmail: req.email || "",
          ownerDisplayName: req.platform.displayName || req.email || "",
          status: "active",
          payoutEnabled: false,
          createdBy: req.uid,
          ...timestamps,
        });
        transaction.set(db.collection("groupMembers").doc(`${rawSlug}_${req.uid}`), {
          groupId: rawSlug,
          uid: req.uid,
          email: req.email || "",
          displayName: req.platform.displayName || req.email || "",
          role: "manager",
          tabs: [],
          ...timestamps,
        });
        return true;
      });
      if (!created) return res.status(409).json({ error: "GROUP_ID_EXISTS" });
      return res.status(201).json({ id: rawSlug });
    }

    const id = await db.runTransaction(async (transaction) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const suffix = Array.from({ length: 4 }, () => randomInt(36).toString(36)).join("");
        const gid = makeGroupId(name, suffix);
        const ref = db.collection("groups").doc(gid);
        if ((await transaction.get(ref)).exists) continue;
        const timestamps = { createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
        transaction.set(ref, {
          name,
          ...groupType,
          isTest,
          ownerUid: req.uid,
          ownerEmail: req.email || "",
          ownerDisplayName: req.platform.displayName || req.email || "",
          status: "active",
          payoutEnabled: false,
          createdBy: req.uid,
          ...timestamps,
        });
        transaction.set(db.collection("groupMembers").doc(`${gid}_${req.uid}`), {
          groupId: gid,
          uid: req.uid,
          email: req.email || "",
          displayName: req.platform.displayName || req.email || "",
          role: "manager",
          tabs: [],
          ...timestamps,
        });
        return gid;
      }
      return null;
    });
    if (!id) return res.status(503).json({ error: "GROUP_ID_COLLISION" });
    res.status(201).json({ id });
  }));

  router.patch("/groups/:groupId", requireGroupRole({ manager: true }), wrap(async (req, res) => {
    if (!isValidGroupId(req.params.groupId)) return res.status(400).json({ error: "INVALID_GROUP" });
    const { name, sport, status, isTest } = req.body;
    const ref = db.collection("groups").doc(req.params.groupId);
    const current = await ref.get();
    if (!current.exists) return res.status(404).json({ error: "NOT_FOUND" });
    if (req.body.kind !== undefined && req.body.kind !== groupKindOf(current.data())) return res.status(400).json({ error: "GROUP_KIND_IMMUTABLE" });
    if (sport !== undefined && groupKindOf(current.data()) === "shared_bills") return res.status(400).json({ error: "SPORT_NOT_SUPPORTED" });
    if (req.groupRole.role !== "owner" && (sport !== undefined || status !== undefined)) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
    if (sport !== undefined && !isValidSport(sport)) return res.status(400).json({ error: "INVALID_SPORT" });
    if (name !== undefined && (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60)) return res.status(400).json({ error: "INVALID_NAME" });
    if (status !== undefined && !["active", "archived"].includes(status)) return res.status(400).json({ error: "INVALID_STATUS" });
    await ref.update({
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(sport !== undefined ? { sport } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(isTest !== undefined ? { isTest: Boolean(isTest) } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    });
    res.json({ id: req.params.groupId });
  }));

  router.delete("/groups/:groupId", requirePlatform, requireGroupRole({ manager: true }), wrap(async (req, res) => {
    if (!isValidGroupId(req.params.groupId)) return res.status(400).json({ error: "INVALID_GROUP" });
    const ref = db.collection("groups").doc(req.params.groupId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "NOT_FOUND" });
    const groupData = snap.data();
    const isOwner = req.platform?.role === "owner" || groupData.ownerUid === req.uid;
    if (!isOwner) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });

    await ref.update({
      status: "deleted",
      deletedAt: FieldValue.serverTimestamp(),
      deletedBy: req.uid,
    });
    res.json({ ok: true, id: req.params.groupId });
  }));

  router.get("/groups/:groupId/co-managers", requirePlatform, requireGroupRole({ manager: true }), wrap(async (req, res) => {
    const groupSnap = await db.collection("groups").doc(req.params.groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : {};
    const ownerUid = groupData.ownerUid || groupData.createdBy;

    const snap = await db.collection("groupMembers").where("groupId", "==", req.params.groupId).get();
    const members = snap.docs.map((d) => d.data());

    const uids = new Set(members.map((m) => m.uid).filter(Boolean));
    if (ownerUid) uids.add(ownerUid);

    const accountsMap = new Map();
    if (uids.size > 0) {
      const accDocs = await Promise.all(
        Array.from(uids).map((uid) => db.collection("platformAccounts").doc(uid).get())
      );
      accDocs.forEach((doc) => {
        if (doc.exists) accountsMap.set(doc.id, doc.data());
      });
    }

    const enrichedMembers = members.map((m) => {
      const acc = accountsMap.get(m.uid) || {};
      const isOwner = m.uid === ownerUid;
      return {
        ...m,
        displayName: m.displayName || acc.displayName || (isOwner ? groupData.ownerDisplayName : "") || acc.email || "",
        email: m.email || acc.email || (isOwner ? groupData.ownerEmail : "") || "",
        isOwner,
      };
    });

    if (ownerUid && !enrichedMembers.some((m) => m.uid === ownerUid)) {
      const ownerAcc = accountsMap.get(ownerUid) || {};
      enrichedMembers.unshift({
        groupId: req.params.groupId,
        uid: ownerUid,
        email: groupData.ownerEmail || ownerAcc.email || "",
        displayName: groupData.ownerDisplayName || ownerAcc.displayName || ownerAcc.email || "Chủ nhóm",
        role: "owner",
        isOwner: true,
        tabs: ["*"],
      });
    }

    res.json(enrichedMembers);
  }));

  router.post("/groups/:groupId/co-managers", requirePlatform, requireGroupRole({ manager: true }), wrap(async (req, res) => {
    const groupSnap = await db.collection("groups").doc(req.params.groupId).get();
    if (!groupSnap.exists) return res.status(404).json({ error: "NOT_FOUND" });
    const groupData = groupSnap.data();
    const isOwner = req.platform?.role === "owner" || groupData.ownerUid === req.uid;
    if (!isOwner) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });

    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!email) return res.status(400).json({ error: "INVALID_EMAIL" });
    const role = ["manager", "admin"].includes(req.body.role) ? req.body.role : "manager";

    const accSnap = await db.collection("platformAccounts").where("email", "==", email).get();
    if (accSnap.empty) return res.status(404).json({ error: "ACCOUNT_NOT_FOUND" });
    const targetAccount = accSnap.docs[0].data();
    const targetUid = accSnap.docs[0].id;

    const memberRef = db.collection("groupMembers").doc(`${req.params.groupId}_${targetUid}`);
    const timestamps = { updatedAt: FieldValue.serverTimestamp() };
    await memberRef.set({
      groupId: req.params.groupId,
      uid: targetUid,
      email: targetAccount.email,
      displayName: targetAccount.displayName || targetAccount.email,
      role,
      tabs: Array.isArray(req.body.tabs) ? req.body.tabs : [],
      assignedBy: req.uid,
      createdAt: FieldValue.serverTimestamp(),
      ...timestamps,
    }, { merge: true });

    res.status(201).json({ ok: true, uid: targetUid });
  }));

  router.delete("/groups/:groupId/co-managers/:targetUid", requirePlatform, requireGroupRole({ manager: true }), wrap(async (req, res) => {
    const groupSnap = await db.collection("groups").doc(req.params.groupId).get();
    if (!groupSnap.exists) return res.status(404).json({ error: "NOT_FOUND" });
    const groupData = groupSnap.data();
    const isOwner = req.platform?.role === "owner" || groupData.ownerUid === req.uid;
    if (!isOwner) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });

    if (req.params.targetUid === groupData.ownerUid) {
      return res.status(409).json({ error: "CANNOT_REMOVE_OWNER" });
    }

    await db.collection("groupMembers").doc(`${req.params.groupId}_${req.params.targetUid}`).delete();
    res.json({ ok: true });
  }));

  // Get all members across all groups and check which ones are linked to :uid
  router.get("/accounts/:uid/members", requireOwner, wrap(async (req, res) => {
    const targetUid = req.params.uid;
    const allGroups = (await db.collection("groups").get()).docs.filter(
      (d) => d.exists && d.data()?.status !== "deleted"
    );
    const allMembersSnap = await db.collection("members").get();

    // Group members by groupIdOf(mData)
    const membersByGroup = new Map();
    allMembersSnap.docs.forEach((mDoc) => {
      const mData = mDoc.data();
      const gid = groupIdOf(mData);
      if (!membersByGroup.has(gid)) {
        membersByGroup.set(gid, []);
      }
      membersByGroup.get(gid).push({
        id: mDoc.id,
        name: mData.name || "Chưa đặt tên",
        nickname: mData.nickname || "",
        accountUid: mData.accountUid || null,
        isLinked: mData.accountUid === targetUid,
      });
    });

    const result = [];
    for (const gDoc of allGroups) {
      const gid = gDoc.id;
      const gData = gDoc.data();
      const members = membersByGroup.get(gid) || [];
      members.sort((a, b) => a.name.localeCompare(b.name, "vi"));
      if (members.length > 0) {
        result.push({
          groupId: gid,
          groupName: gData.name || gid,
          sport: gData.sport || (gData.kind === "shared_bills" ? "Chia tiền định kỳ" : "Thể thao"),
          members,
        });
      }
    }

    res.json({ groups: result });
  }));

  // Batch link or unlink members across groups to a platform account
  router.post("/accounts/:uid/members", requireOwner, wrap(async (req, res) => {
    const targetUid = req.params.uid;
    const { memberKeys } = req.body || {}; // array of { groupId, memberId }
    if (!Array.isArray(memberKeys)) {
      return res.status(400).json({ error: "INVALID_INPUT" });
    }

    const targetAccSnap = await db.collection("platformAccounts").doc(targetUid).get();
    if (!targetAccSnap.exists) {
      return res.status(404).json({ error: "ACCOUNT_NOT_FOUND" });
    }
    const targetAcc = targetAccSnap.data();
    const isTargetOwner = targetAcc.role === "owner";

    const selectedMemberIds = new Set(memberKeys.map((k) => k.memberId));
    const existingLinkedSnap = await db.collection("members").where("accountUid", "==", targetUid).get();

    const batch = db.batch();

    // 1. Unlink unselected members
    existingLinkedSnap.docs.forEach((d) => {
      if (!selectedMemberIds.has(d.id)) {
        batch.update(d.ref, {
          accountUid: FieldValue.delete(),
          accountAvatarUrl: FieldValue.delete(),
          ...(isTargetOwner ? { isPlatformOwner: false } : {}),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: req.uid,
        });
      }
    });

    // 2. Link newly selected members
    const targetAvatar = targetAcc.avatarUrl || FieldValue.delete();
    for (const item of memberKeys) {
      if (item.memberId) {
        const ref = db.collection("members").doc(item.memberId);
        batch.update(ref, {
          accountUid: targetUid,
          accountAvatarUrl: targetAvatar,
          ...(isTargetOwner ? { isPlatformOwner: true } : {}),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: req.uid,
        });
      }
    }

    await batch.commit();
    res.json({ success: true, linkedCount: selectedMemberIds.size });
  }));

  // Settlement Overview (Super Admin sees all, Managers see managed groups + their fronted matches waiting for Super Admin)
  router.get("/settlement/overview", requirePlatform, wrap(async (req, res) => {
    const isSuperAdmin = req.platform?.role === "owner";
    const includeTest = req.query?.includeTest === "true";
    const groupsSnap = await db.collection("groups").where("status", "==", "active").get();
    const allGroupNames = new Map(groupsSnap.docs.map((d) => [d.id, d.data().name || d.id]));

    // Pre-fetch all owners to identify owner payers across all groups
    const ownerUidsSet = await loadOwnerUids(db);
    if (isSuperAdmin) ownerUidsSet.add(req.uid);
    const resolvePayoutRecipient = createPayoutResolver(db);

    const groupsData = [];
    const waitingForSuperAdmin = [];
    const allOwnerScopeMatches = [];
    const allEarlyPayoutMatches = [];
    const sixtyDaysAgoMs = Date.now() - 60 * 24 * 60 * 60 * 1000;
    let totalPendingAmount = 0;
    let totalGrossAmount = 0;
    let totalCollectedAmount = 0;
    let totalPayosCollectedAmount = 0;
    let totalShareAmount = 0;
    let totalUncollectedAmount = 0;
    let pendingGroupsCount = 0;
    let pendingMatchesCount = 0;

    for (const gDoc of groupsSnap.docs) {
      const gData = gDoc.data();
      const gid = gDoc.id;
      if (!includeTest && isTestGroup(gData)) continue;

      const isDirectOwner = gData.ownerUid === req.uid;
      let isCoManager = false;
      if (!isSuperAdmin && !isDirectOwner) {
        const coMemDoc = await db.collection("groupMembers").doc(`${gid}_${req.uid}`).get();
        if (coMemDoc.exists && ["manager", "admin"].includes(coMemDoc.data()?.role)) {
          isCoManager = true;
        }
      }
      const managesThisGroup = isSuperAdmin || isDirectOwner || isCoManager;

      // Payout settings (recipient bank & QR)
      const payoutSnap = await db.collection("groups").doc(gid).collection("settings").doc("payout").get();
      const payout = payoutSnap.exists ? payoutSnap.data() : {};

      // Owner/Manager info
      const ownerUid = gData.ownerUid || gData.createdBy;
      let managerName = gData.ownerDisplayName || "";
      let managerEmail = gData.ownerEmail || "";
      if ((!managerName || !managerEmail) && ownerUid) {
        const accSnap = await db.collection("platformAccounts").doc(ownerUid).get();
        if (accSnap.exists) {
          managerName = managerName || accSnap.data().displayName || accSnap.data().email || "";
          managerEmail = managerEmail || accSnap.data().email || "";
        }
      }

      // Query members for this group to resolve payer names & account links
      const membersSnap = await db.collection("members").where("groupId", "==", gid).get();
      const membersMap = new Map();
      membersSnap.docs.forEach((mDoc) => {
        const mData = mDoc.data();
        membersMap.set(mDoc.id, {
          id: mDoc.id,
          name: mData.name,
          nickname: mData.nickname || "",
          isPlatformOwner: !!mData.isPlatformOwner,
          accountUid: mData.accountUid || null,
        });
      });

      // Query matches for this group
      const matchesSnap = await db.collection("matches")
        .where("groupId", "==", gid)
        .where("status", "in", ["PUBLISHED", "COMPLETED"])
        .get();

      const pendingMatchDocs = matchesSnap.docs.filter((mDoc) => mDoc.data().payoutStatus !== "PAID_OUT");

      // Concurrently query shares for all pending matches to calculate collection progress
      const sharesSnapshots = await Promise.all(
        pendingMatchDocs.map((mDoc) => db.collection(`matches/${mDoc.id}/shares`).get())
      );

      const pendingMatches = [];
      let groupPendingAmount = 0;

      pendingMatchDocs.forEach((mDoc, idx) => {
        const m = mDoc.data();
        const sharesSnap = sharesSnapshots[idx];
        const shareSummary = summarizeMatchShares({
          shares: sharesSnap.docs.map((sDoc) => sDoc.data()),
          membersMap,
          ownerUidsSet,
          paidByMemberId: m.paidByMemberId || null,
        });
        const {
          collectedAmount,
          payosCollectedAmount,
          systemAutoAmount,
          ownerAutoPaidAmount,
          manualCashAmount,
          pendingShareAmount,
          totalShareAmount,
          pendingSharesCount,
          paidSharesCount,
          isFullyCollected,
          payerShare,
          ownerAutoPaidMembers,
          manualCashMembers,
          pendingMembers,
        } = shareSummary;
        const grossAmount = getMatchGrossAmount(m);
        const subsidyAmount = Array.isArray(m?.expenseItems)
          ? Math.round(
              m.expenseItems
                .filter((e) => e.type === "SUBSIDY")
                .reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
            )
          : 0;
        const expectedPayosAmount = totalShareAmount > 0
          ? payosCollectedAmount + manualCashAmount + pendingShareAmount
          : grossAmount;
        const missingFromBankAmount = totalShareAmount > 0
          ? manualCashAmount + pendingShareAmount
          : Math.max(0, grossAmount - payosCollectedAmount);

        let paidByName = "";
        let isManagerPayer = false;
        let isOwnerPayer = false;
        let isCurrentCallerPayer = false;
        let payerAccountUid = null;

        if (m.paidByMemberId && membersMap.has(m.paidByMemberId)) {
          const memberObj = membersMap.get(m.paidByMemberId);
          payerAccountUid = memberObj.accountUid;
          paidByName = memberObj.name;
          isOwnerPayer = !!memberObj.isPlatformOwner || (memberObj.accountUid && ownerUidsSet.has(memberObj.accountUid));
          isCurrentCallerPayer = memberObj.accountUid === req.uid;
        } else if (m.paidByMemberId) {
          paidByName = "Thành viên #" + m.paidByMemberId.slice(0, 6);
        } else {
          paidByName = managerName || "Quản lý nhóm";
          isManagerPayer = true;
          isOwnerPayer = ownerUidsSet.has(ownerUid);
          isCurrentCallerPayer = ownerUid === req.uid;
        }

        const payerShareStatus = payerShare ? (payerShare.status || "PENDING") : "NONE";
        // If owner payer, 0 refund needed. If payer already paid via PayOS, refund gross amount; otherwise deduct payer share.
        const { payerShareAmount, payerSharePaid, netPayoutAmount } = computeNetPayout({ grossAmount, payerShare, isOwnerPayer });

        let dateIso = null;
        if (m.date?.toDate) {
          dateIso = m.date.toDate().toISOString();
        } else if (m.date) {
          dateIso = new Date(m.date).toISOString();
        }

        const matchRecord = {
          id: mDoc.id,
          groupId: gid,
          groupName: gData.name,
          date: dateIso,
          totalAmount: grossAmount,
          grossAmount,
          subsidyAmount,
          payerShareAmount,
          payerSharePaid,
          payerShareStatus,
          netPayoutAmount,
          venueName: m.venueName || null,
          status: m.status,
          paidByMemberId: m.paidByMemberId || null,
          paidByMemberName: paidByName,
          isManagerPayer,
          isOwnerPayer,
          payerAccountUid,
          collectedAmount,
          payosCollectedAmount,
          systemAutoAmount,
          ownerAutoPaidAmount,
          manualCashAmount,
          pendingShareAmount,
          expectedPayosAmount,
          missingFromBankAmount,
          totalShareAmount,
          pendingSharesCount,
          paidSharesCount,
          isFullyCollected,
          ownerAutoPaidMembers,
          manualCashMembers,
          pendingMembers,
        };

        // If current caller fronted this match (as manager or linked member), track for reimbursement from Super Admin
        if (isCurrentCallerPayer && !isSuperAdmin) {
          waitingForSuperAdmin.push(matchRecord);
        }

        // For group settlement list:
        // Super Admin sees all matches; Manager only sees matches in groups they manage (excluding matches they themselves fronted)
        if (managesThisGroup) {
          if (isSuperAdmin) {
            if (!isOwnerPayer) groupPendingAmount += netPayoutAmount;
            pendingMatches.push(matchRecord);
          } else if (!isCurrentCallerPayer) {
            groupPendingAmount += netPayoutAmount;
            pendingMatches.push(matchRecord);
          }
        }
      });

      // Refund recipient per match: payer's own account payout, then group fallback.
      for (const pm of [...pendingMatches, ...waitingForSuperAdmin.filter((w) => w.groupId === gid && !pendingMatches.includes(w))]) {
        pm.payoutRecipient = await resolvePayoutRecipient({
          groupId: gid,
          payerAccountUid: pm.payerAccountUid,
          isManagerPayer: pm.isManagerPayer,
          groupOwnerUid: ownerUid,
        });
      }

      // If manager does not manage this group, skip adding to groupsData
      if (!managesThisGroup) continue;

      // Sort pending matches by date descending
      pendingMatches.sort((a, b) => {
        const tA = a.date ? new Date(a.date).getTime() : 0;
        const tB = b.date ? new Date(b.date).getTime() : 0;
        return tB - tA;
      });
      if (isSuperAdmin) {
        allOwnerScopeMatches.push(...pendingMatches);

        // Scan recently paid-out non-owner matches settled by Platform Owner so
        // real early reimbursements missing PayOS inflows are tracked without pulling
        // ancient non-Slack matches, bulk cleanups, or manager-settled matches.
        const earlyCandidateDocs = matchesSnap.docs.filter((mDoc) => {
          const m = mDoc.data();
          if (m.payoutStatus !== "PAID_OUT") return false;
          if (m.earlyReconciliationClosed || m.payoutBulkCleanup) return false;
          if (m.paidOutBy && !ownerUidsSet.has(m.paidOutBy)) return false;
          if (!m.paidOutBy && /Settled by Manager/i.test(String(m.payoutNote || ""))) return false;
          const paidOutMs = m.paidOutAt?.toDate
            ? m.paidOutAt.toDate().getTime()
            : m.paidOutAt
              ? new Date(m.paidOutAt).getTime()
              : 0;
          return Boolean(paidOutMs && paidOutMs >= sixtyDaysAgoMs);
        });
        if (earlyCandidateDocs.length > 0) {
          const earlySharesSnaps = await Promise.all(
            earlyCandidateDocs.map((mDoc) => db.collection(`matches/${mDoc.id}/shares`).get())
          );
          earlyCandidateDocs.forEach((mDoc, idx) => {
            const m = mDoc.data();
            let paidByName = "";
            let isOwnerPayer = false;
            let resolvedPayerMemberId = m.paidByMemberId || null;
            if (m.paidByMemberId && membersMap.has(m.paidByMemberId)) {
              const memberObj = membersMap.get(m.paidByMemberId);
              paidByName = memberObj.name;
              isOwnerPayer = !!memberObj.isPlatformOwner || (memberObj.accountUid && ownerUidsSet.has(memberObj.accountUid));
            } else if (m.paidByMemberId) {
              paidByName = m.paidByMemberName || "Thành viên #" + m.paidByMemberId.slice(0, 6);
            } else {
              paidByName = m.paidByMemberName || managerName || "Quản lý nhóm";
              isOwnerPayer = ownerUidsSet.has(ownerUid);
              if (!isOwnerPayer && ownerUid) {
                for (const [mId, mObj] of membersMap.entries()) {
                  if (mObj.accountUid === ownerUid) {
                    resolvedPayerMemberId = mId;
                    break;
                  }
                }
              }
            }
            if (isOwnerPayer) return;

            const allShares = earlySharesSnaps[idx].docs.map((sDoc) => sDoc.data());
            const rawPayerShare = resolvedPayerMemberId
              ? allShares.find((s) => s.memberId === resolvedPayerMemberId)
              : null;
            // If the payer's own share was already deducted from the early payout,
            // exclude it so we do not double-count it as receivable.
            const payerShareDeducted =
              typeof m.payoutPayerShareAmount === "number"
                ? m.payoutPayerShareAmount > 0
                : Boolean(rawPayerShare && !(rawPayerShare.status === "PAID" && rawPayerShare.channel !== "MANUAL"));
            const sharesForCollection =
              payerShareDeducted && resolvedPayerMemberId
                ? allShares.filter((s) => s.memberId !== resolvedPayerMemberId)
                : allShares;
            const shareSummary = summarizeMatchShares({
              shares: sharesForCollection,
              membersMap,
              ownerUidsSet,
              paidByMemberId: resolvedPayerMemberId,
            });
            const grossAmount = getMatchGrossAmount(m);
            const expectedPayosAmount = shareSummary.totalShareAmount > 0
              ? shareSummary.payosCollectedAmount + shareSummary.manualCashAmount + shareSummary.pendingShareAmount
              : grossAmount;
            const missingFromBankAmount = shareSummary.totalShareAmount > 0
              ? shareSummary.manualCashAmount + shareSummary.pendingShareAmount
              : Math.max(0, grossAmount - shareSummary.payosCollectedAmount);
            if (missingFromBankAmount <= 0) return;

            const dateIso = m.date?.toDate ? m.date.toDate().toISOString() : (m.date ? new Date(m.date).toISOString() : null);
            const paidOutAtIso = m.paidOutAt?.toDate ? m.paidOutAt.toDate().toISOString() : (m.paidOutAt ? new Date(m.paidOutAt).toISOString() : null);
            const hasTransfer = Boolean(m.payoutTransferMemo && String(m.payoutNote || "").includes(m.payoutTransferMemo));
            allEarlyPayoutMatches.push({
              id: mDoc.id,
              groupId: gid,
              groupName: gData.name,
              date: dateIso,
              venueName: m.venueName || null,
              totalAmount: grossAmount,
              grossAmount,
              payosCollectedAmount: shareSummary.payosCollectedAmount,
              ownerAutoPaidAmount: shareSummary.ownerAutoPaidAmount,
              manualCashAmount: shareSummary.manualCashAmount,
              pendingShareAmount: shareSummary.pendingShareAmount,
              expectedPayosAmount,
              missingFromBankAmount,
              pendingSharesCount: shareSummary.pendingSharesCount,
              paidByMemberName: paidByName,
              isOwnerPayer: false,
              paidOutAt: paidOutAtIso,
              payoutNetAmount: m.payoutNetAmount !== undefined ? m.payoutNetAmount : null,
              payoutTransferMemo: hasTransfer ? m.payoutTransferMemo : null,
              ownerAutoPaidMembers: shareSummary.ownerAutoPaidMembers,
              manualCashMembers: shareSummary.manualCashMembers,
              pendingMembers: shareSummary.pendingMembers,
            });
          });
        }
      }

      // Group pending matches by member/payer
      const payerGroupsMap = new Map();
      pendingMatches.forEach((pm) => {
        const key = pm.paidByMemberId || `mgr_${gid}`;
        if (!payerGroupsMap.has(key)) {
          payerGroupsMap.set(key, {
            payerId: pm.paidByMemberId || null,
            payerName: pm.paidByMemberName,
            isManager: pm.isManagerPayer,
            isOwner: pm.isOwnerPayer,
            payoutRecipient: pm.payoutRecipient || null,
            totalGrossAmount: 0,
            totalPayerShareAmount: 0,
            totalNetAmount: 0,
            totalAmount: 0,
            matches: [],
          });
        }
        const item = payerGroupsMap.get(key);
        item.totalGrossAmount += pm.grossAmount;
        item.totalPayerShareAmount += pm.payerShareAmount;
        item.totalNetAmount += pm.netPayoutAmount;
        item.totalAmount += pm.netPayoutAmount;
        item.matches.push(pm);
      });
      const payerGroups = Array.from(payerGroupsMap.values());

      const pendingMatchesNeedingReimbursement = pendingMatches.filter((pm) => !pm.isOwnerPayer);
      if (pendingMatchesNeedingReimbursement.length > 0) {
        pendingGroupsCount++;
        pendingMatchesCount += pendingMatchesNeedingReimbursement.length;
        totalPendingAmount += groupPendingAmount;
        pendingMatchesNeedingReimbursement.forEach((pm) => {
          totalGrossAmount += (pm.grossAmount || 0);
          totalCollectedAmount += (pm.collectedAmount || 0);
          totalPayosCollectedAmount += (pm.payosCollectedAmount || 0);
          totalShareAmount += (pm.totalShareAmount || 0);
          totalUncollectedAmount += Math.max(0, (pm.totalShareAmount || pm.grossAmount || 0) - (pm.collectedAmount || 0));
        });
      }

      groupsData.push({
        groupId: gid,
        groupName: gData.name,
        sport: gData.sport,
        managerName: managerName || "Chủ nhóm",
        managerEmail,
        payoutRecipient: {
          bankBin: payout.bankBin || "",
          bankName: payout.bankName || "",
          accountNumber: payout.accountNumber || "",
          accountHolder: payout.accountHolder || managerName || "",
          qrCodeUrl: payout.qrCodeUrl || "",
        },
        pendingMatches,
        payerGroups,
        pendingAmount: groupPendingAmount,
        pendingCount: pendingMatchesNeedingReimbursement.length,
      });
    }

    groupsData.sort((a, b) => b.pendingAmount - a.pendingAmount);

    let actualBankBalance = null;
    let actualBankBalanceUpdatedAt = null;
    let actualBankBalanceAutoUpdatedAt = null;
    let bankLedger = [];
    let bankAnchorSummary = null;
    const toIso = (v) => (v?.toDate ? v.toDate().toISOString() : (v || null));
    if (isSuperAdmin) {
      try {
        const sSnap = await settlementRef(db).get();
        if (sSnap.exists) {
          const s = sSnap.data();
          actualBankBalance = s.actualBankBalance != null ? Math.round(Number(s.actualBankBalance)) : null;
          actualBankBalanceUpdatedAt = toIso(s.updatedAt);
          actualBankBalanceAutoUpdatedAt = toIso(s.autoUpdatedAt);
        }
        const ledgerSnap = await ledgerCol(db).orderBy("createdAt", "desc").limit(50).get();
        const rawLedger = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const displayLedger = rawLedger.slice(0, 25);

        // Enrich older PayOS ledger entries with groupName and memberName when missing.
        const prByOrderCode = new Map();
        const memberNameById = new Map();
        const missingOrderCodes = [...new Set(
          displayLedger.filter((l) => l.orderCode && !l.memberName).map((l) => String(l.orderCode))
        )];
        if (missingOrderCodes.length > 0 && typeof db.getAll === "function") {
          try {
            const prSnaps = await db.getAll(...missingOrderCodes.map((oc) => db.collection("paymentRequests").doc(oc)));
            const memberIds = new Set();
            prSnaps.forEach((snap) => {
              if (!snap.exists) return;
              const pr = snap.data();
              prByOrderCode.set(snap.id, pr);
              const mId = pr.memberId || (Array.isArray(pr.memberIds) ? pr.memberIds[0] : null);
              if (mId) memberIds.add(mId);
            });
            if (memberIds.size > 0) {
              const mSnaps = await db.getAll(...Array.from(memberIds).map((id) => db.collection("members").doc(id)));
              mSnaps.forEach((snap) => {
                if (snap.exists && snap.data().name) memberNameById.set(snap.id, snap.data().name);
              });
            }
          } catch {
            // Non-fatal enrichment fallback: ledger still renders raw fields.
          }
        }

        bankLedger = displayLedger.map((l) => {
          const amount = Math.round(Number(l.amount) || 0);
          const delta = typeof l.delta === "number"
            ? Math.round(l.delta)
            : (l.type === "out" ? -amount : amount);
          const balanceBefore = l.balanceBefore != null ? Math.round(Number(l.balanceBefore)) : null;
          const balanceAfter = l.type === "set"
            ? amount
            : (balanceBefore != null ? balanceBefore + delta : null);
          const pr = l.orderCode ? prByOrderCode.get(String(l.orderCode)) : null;
          const resolvedGroupId = l.groupId || pr?.groupId || null;
          const resolvedMemberId = l.memberId || pr?.memberId || (Array.isArray(pr?.memberIds) ? pr.memberIds[0] : null) || null;
          const resolvedMemberName = l.memberName || (resolvedMemberId ? memberNameById.get(resolvedMemberId) || null : null);

          return {
            id: l.id,
            type: l.type,
            source: l.source || null,
            amount,
            delta,
            balanceBefore,
            balanceAfter,
            note: l.note || "",
            groupId: resolvedGroupId,
            groupName: l.groupName || (resolvedGroupId ? allGroupNames.get(resolvedGroupId) || null : null),
            memberName: resolvedMemberName,
            orderCode: l.orderCode || null,
            matchIds: l.matchIds || [],
            createdAt: toIso(l.createdAt),
          };
        });

        const anchorIdx = rawLedger.findIndex((l) => l.type === "set" && l.note !== "Xoá số dư");
        if (anchorIdx >= 0 && actualBankBalance != null) {
          const anchorEntry = rawLedger[anchorIdx];
          const sinceAnchor = rawLedger.slice(0, anchorIdx);
          const inEntries = sinceAnchor.filter((l) => l.type === "in");
          const outEntries = sinceAnchor.filter((l) => l.type === "out");
          bankAnchorSummary = {
            anchorAmount: Math.round(Number(anchorEntry.amount) || 0),
            anchorAt: toIso(anchorEntry.createdAt),
            payosInSinceAnchor: Math.round(inEntries.reduce((s, l) => s + Math.abs(Number(l.delta ?? l.amount) || 0), 0)),
            settleOutSinceAnchor: Math.round(outEntries.reduce((s, l) => s + Math.abs(Number(l.delta ?? l.amount) || 0), 0)),
            inCountSinceAnchor: inEntries.length,
            outCountSinceAnchor: outEntries.length,
            expectedBalance: actualBankBalance,
          };
        }
      } catch (err) {
        console.warn("Failed to fetch settlement settings:", err?.message);
      }
    }

    res.json({
      isSuperAdmin,
      actualBankBalance,
      actualBankBalanceUpdatedAt,
      actualBankBalanceAutoUpdatedAt,
      bankLedger,
      bankAnchorSummary,
      summary: {
        totalPendingAmount: Math.round(totalPendingAmount),
        totalGrossAmount: Math.round(totalGrossAmount),
        totalCollectedAmount: Math.round(totalCollectedAmount),
        // Only money that really entered the platform bank (PayOS), excluding MANUAL / auto-offset shares.
        totalPayosCollectedAmount: Math.round(totalPayosCollectedAmount),
        totalShareAmount: Math.round(totalShareAmount),
        totalUncollectedAmount: Math.round(totalUncollectedAmount),
        pendingGroupsCount,
        pendingMatchesCount,
        waitingForSuperAdminAmount: Math.round(waitingForSuperAdmin.reduce((sum, m) => sum + m.totalAmount, 0)),
        waitingForSuperAdminCount: waitingForSuperAdmin.length,
      },
      waitingForSuperAdmin,
      groups: groupsData,
      ownerReconciliation: isSuperAdmin ? buildOwnerReconciliation(allOwnerScopeMatches, allEarlyPayoutMatches) : null,
    });
  }));

  // Save actual bank balance for Super Admin reconciliation
  router.post("/settlement/bank-balance", requireOwner, wrap(async (req, res) => {
    const { balance, previousBalance } = req.body || {};
    const numeric = (balance === null || balance === "" || isNaN(Number(balance))) ? null : Math.round(Number(balance));
    const toNumberOrNull = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Math.round(Number(v));
    let conflict = null;
    await db.runTransaction(async (transaction) => {
      conflict = null;
      // conflict holds { actualBankBalance } when the stored number changed under the client.
      const snap = await transaction.get(settlementRef(db));
      const current = snap.exists && typeof snap.data().actualBankBalance === "number" ? Math.round(snap.data().actualBankBalance) : null;
      // Optimistic check: if money moved in/out since the client loaded the number, do not overwrite it silently.
      if (previousBalance !== undefined && toNumberOrNull(previousBalance) !== current) {
        conflict = { actualBankBalance: current };
        return;
      }
      transaction.set(settlementRef(db), {
        actualBankBalance: numeric,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: req.uid,
      }, { merge: true });
      transaction.set(ledgerCol(db).doc(), {
        type: "set",
        source: "manual",
        amount: numeric ?? 0,
        delta: numeric != null && current != null ? numeric - current : 0,
        balanceBefore: current,
        note: numeric == null ? "Xoá số dư" : "Nhập số dư thực tế",
        createdBy: req.uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    if (conflict) {
      return res.status(409).json({ error: "BALANCE_CHANGED", actualBankBalance: conflict.actualBankBalance });
    }
    res.json({
      success: true,
      actualBankBalance: numeric,
      updatedAt: new Date().toISOString(),
    });
  }));

  // Link or Unlink a member as Platform Owner / Super Admin (Only Super Admin can set this)
  router.post("/settlement/link-owner-member", requireOwner, wrap(async (req, res) => {
    const { groupId, memberId, isPlatformOwner } = req.body || {};
    if (!groupId || !memberId || typeof isPlatformOwner !== "boolean") {
      return res.status(400).json({ error: "INVALID_INPUT" });
    }
    const memberRef = db.collection("members").doc(memberId);
    const snap = await memberRef.get();
    if (!snap.exists) {
      return res.status(404).json({ error: "MEMBER_NOT_FOUND" });
    }
    await memberRef.update({
      isPlatformOwner,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: req.uid,
    });
    res.json({ success: true, memberId, isPlatformOwner });
  }));

  // Batch Settle Matches (Super Admin marks matches as paid out, or Managers mark matches in groups they manage)
  router.post("/settlement/batch-settle", requirePlatform, wrap(async (req, res) => {
    const isSuperAdmin = req.platform?.role === "owner";
    const { groupId, matchIds, allPast, note } = req.body;
    let targetMatchIds = Array.isArray(matchIds) ? matchIds : [];

    // If manager, verify they manage this group
    if (!isSuperAdmin) {
      if (!groupId) return res.status(400).json({ error: "GROUP_ID_REQUIRED" });
      const gSnap = await db.collection("groups").doc(groupId).get();
      if (!gSnap.exists) return res.status(404).json({ error: "GROUP_NOT_FOUND" });
      const isDirectOwner = gSnap.data().ownerUid === req.uid;
      let isCoManager = false;
      if (!isDirectOwner) {
        const coMemDoc = await db.collection("groupMembers").doc(`${groupId}_${req.uid}`).get();
        if (coMemDoc.exists && ["manager", "admin"].includes(coMemDoc.data()?.role)) {
          isCoManager = true;
        }
      }
      if (!isDirectOwner && !isCoManager) {
        return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
      }
    }

    if (allPast) {
      if (!isSuperAdmin) return res.status(403).json({ error: "SUPER_ADMIN_ONLY" });
      let q = db.collection("matches");
      if (groupId) q = q.where("groupId", "==", groupId);
      const snap = await q.get();
      const nowMs = Date.now();
      snap.docs.forEach((d) => {
        const m = d.data();
        if (m.payoutStatus !== "PAID_OUT") {
          const dTime = m.date?.toDate ? m.date.toDate().getTime() : (new Date(m.date)).getTime();
          if (dTime < nowMs) {
            targetMatchIds.push(d.id);
          }
        }
      });
    }

    if (targetMatchIds.length === 0) {
      return res.json({ success: true, count: 0 });
    }

    const matchDocs = await Promise.all(targetMatchIds.map((mId) => db.collection("matches").doc(mId).get()));
    const ownerUids = await loadOwnerUids(db);
    if (isSuperAdmin) ownerUids.add(req.uid);
    const groupCache = new Map();
    // Real bank money only leaves the super admin's account for explicit settles
    // (not the "allPast" cleanup) of matches fronted by someone else.
    const anchorSnap = isSuperAdmin && !allPast ? await settlementRef(db).get() : null;
    const trackBank = Boolean(anchorSnap && anchorSnap.exists && typeof anchorSnap.data().actualBankBalance === "number");
    let bankOutTotal = 0;
    const bankOutMatchIds = [];
    const bankLedgerRef = ledgerCol(db).doc();
    const batch = db.batch();
    // Transfer memo shown in the VietQR dialog, kept so history can be matched with the bank statement.
    const transferMemo = typeof req.body.transferMemo === "string" && /^[A-Z0-9 ]{1,25}$/.test(req.body.transferMemo)
      ? req.body.transferMemo
      : null;
    const transferTotal = transferMemo && Number.isInteger(req.body.transferTotal) && req.body.transferTotal > 0
      ? req.body.transferTotal
      : null;
    const transferCount = transferMemo
      ? matchDocs.filter((d) => d.exists && d.data().payoutStatus !== "PAID_OUT").length
      : null;
    for (const mDoc of matchDocs) {
      if (!mDoc.exists) continue;
      const m = mDoc.data();
      // Idempotent: a match that is already paid out must not be settled (or deducted) twice.
      if (m.payoutStatus === "PAID_OUT") continue;
      const calc = await computeMatchSettlement({ db, matchId: mDoc.id, match: m, ownerUids, groupCache });
      const grossAmount = calc.grossAmount;
      // Keep the stored snapshot semantics: payer share is only deducted when it is not paid via PayOS.
      const payerShareAmount = calc.payerSharePaid ? 0 : calc.payerShareAmount;
      const netAmount = calc.netPayoutAmount;
      const finalPayerName = calc.payerName || (m.paidByMemberId ? "Thành viên" : "Quản lý nhóm");
      const deductFromBank = trackBank && !calc.isOwnerPayer && netAmount > 0;
      if (deductFromBank) {
        bankOutTotal += netAmount;
        bankOutMatchIds.push(mDoc.id);
      }

      batch.update(mDoc.ref, {
        payoutStatus: "PAID_OUT",
        payoutGrossAmount: grossAmount,
        payoutPayerShareAmount: payerShareAmount,
        payoutNetAmount: netAmount,
        paidByMemberName: finalPayerName,
        payoutRecipientName: finalPayerName,
        paidOutAt: FieldValue.serverTimestamp(),
        paidOutBy: req.uid,
        payoutNote: note || (isSuperAdmin ? "Batch settled by Super Admin" : "Settled by Manager"),
        payoutTransferMemo: transferMemo,
        payoutTransferTotal: transferTotal,
        payoutTransferCount: transferCount,
        ...(allPast ? { payoutBulkCleanup: true } : {}),
        updatedAt: FieldValue.serverTimestamp(),
        ...(deductFromBank ? { bankLedgerOutId: bankLedgerRef.id, bankLedgerOutAmount: netAmount } : {}),
      });
    }
    if (bankOutTotal > 0) {
      applyBankDelta({
        writer: batch, db, FieldValue, anchorSnap, ledgerId: bankLedgerRef.id,
        entry: {
          type: "out",
          source: "settle",
          amount: bankOutTotal,
          groupId: groupId || null,
          matchIds: bankOutMatchIds,
          note: note || "Hoàn tiền ứng sân",
          createdBy: req.uid,
        },
      });
    }
    await batch.commit();

    res.json({ success: true, count: targetMatchIds.length, bankOutAmount: bankOutTotal });
  }));

  // Dismiss an early-reimbursed match from Owner Reconciliation once offline/manual cash is verified.
  router.post("/settlement/close-early-reconciliation", requireOwner, wrap(async (req, res) => {
    const rawIds = Array.isArray(req.body?.matchIds)
      ? req.body.matchIds
      : req.body?.matchId
        ? [req.body.matchId]
        : [];
    const matchIds = [...new Set(rawIds.filter((id) => typeof id === "string" && id.trim().length > 0))];
    if (matchIds.length === 0) {
      return res.status(400).json({ error: "MATCH_ID_REQUIRED" });
    }
    const batch = db.batch();
    let count = 0;
    const docs = await Promise.all(matchIds.map((id) => db.collection("matches").doc(id).get()));
    for (const d of docs) {
      if (!d.exists) continue;
      batch.update(d.ref, {
        earlyReconciliationClosed: true,
        earlyReconciliationClosedAt: FieldValue.serverTimestamp(),
        earlyReconciliationClosedBy: req.uid,
        updatedAt: FieldValue.serverTimestamp(),
      });
      count++;
    }
    if (count > 0) await batch.commit();
    res.json({ success: true, count });
  }));

  // Settlement History: View past settled matches
  router.get("/settlement/history", requirePlatform, wrap(async (req, res) => {
    const isSuperAdmin = req.platform?.role === "owner";
    const includeTest = req.query?.includeTest === "true";
    const { groupId, limit = 50 } = req.query;

    // Preload groups, members, and platformAccounts for fast and robust resolution
    const [allGroupsSnap, allMembersSnap, allAccountsSnap] = await Promise.all([
      db.collection("groups").get(),
      db.collection("members").get(),
      db.collection("platformAccounts").get(),
    ]);

    const groupsMap = new Map();
    allGroupsSnap.docs.forEach((d) => groupsMap.set(d.id, d.data()));

    const membersMap = new Map();
    const myLinkedMemberIds = new Set();
    allMembersSnap.docs.forEach((d) => {
      const data = d.data();
      membersMap.set(d.id, { id: d.id, ...data });
      if (data.accountUid === req.uid) {
        myLinkedMemberIds.add(d.id);
      }
    });

    const accountsMap = new Map();
    allAccountsSnap.docs.forEach((d) => accountsMap.set(d.id, d.data()));

    // Managed groups for current user
    const managedGroupIds = new Set();
    if (isSuperAdmin) {
      allGroupsSnap.docs.forEach((d) => managedGroupIds.add(d.id));
    } else {
      const ownedGroups = await db.collection("groups").where("ownerUid", "==", req.uid).get();
      const coGroups = await db.collection("groupMembers").where("uid", "==", req.uid).get();
      ownedGroups.docs.forEach((d) => managedGroupIds.add(d.id));
      coGroups.docs.forEach((d) => {
        if (["manager", "admin"].includes(d.data().role)) managedGroupIds.add(d.data().groupId);
      });
    }

    // Determine target groups
    let targetGroupIds = [];
    if (groupId) {
      const managesThis = managedGroupIds.has(groupId);
      const hasMemberInGroup = Array.from(myLinkedMemberIds).some((mId) => {
        const mObj = membersMap.get(mId);
        return mObj && (mObj.groupId === groupId || (!mObj.groupId && groupId === DEFAULT_GROUP_ID));
      });
      if (!managesThis && !hasMemberInGroup && !isSuperAdmin) {
        return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
      }
      targetGroupIds = [groupId];
    } else {
      // If no groupId specified, inspect non-test groups in the system by default
      targetGroupIds = allGroupsSnap.docs
        .filter((d) => includeTest || !isTestGroup(d.data()))
        .map((d) => d.id);
    }

    const history = [];
    for (const gid of targetGroupIds) {
      const gData = groupsMap.get(gid) || {};
      const gName = gData.name || gid;
      const ownerUid = gData.ownerUid;
      let managerName = gData.ownerDisplayName || "";
      if (!managerName && ownerUid && accountsMap.has(ownerUid)) {
        managerName = accountsMap.get(ownerUid).displayName || accountsMap.get(ownerUid).email || "";
      }

      const managesThisGroup = isSuperAdmin || managedGroupIds.has(gid);
      const hasMemberInGroup = Array.from(myLinkedMemberIds).some((mId) => {
        const mObj = membersMap.get(mId);
        return mObj && (mObj.groupId === gid || (!mObj.groupId && gid === DEFAULT_GROUP_ID));
      });

      // If user does not manage this group and has no linked member in it, skip querying
      if (!managesThisGroup && !hasMemberInGroup) {
        continue;
      }

      const matchesSnap = await db.collection("matches")
        .where("groupId", "==", gid)
        .where("payoutStatus", "==", "PAID_OUT")
        .get();

      matchesSnap.docs.forEach((d) => {
        const m = d.data();
        const isCurrentCallerPayer = (m.paidByMemberId && myLinkedMemberIds.has(m.paidByMemberId)) ||
          (!m.paidByMemberId && ownerUid === req.uid) ||
          (m.paidOutRecipientId && m.paidOutRecipientId === req.uid);

        // Security check: If manager does not manage this group, they can ONLY view matches where they were the payer
        if (!managesThisGroup && !isCurrentCallerPayer) {
          return;
        }

        let dateIso = null;
        if (m.date?.toDate) dateIso = m.date.toDate().toISOString();
        else if (m.date) dateIso = new Date(m.date).toISOString();

        let paidOutAtIso = null;
        if (m.paidOutAt?.toDate) paidOutAtIso = m.paidOutAt.toDate().toISOString();
        else if (m.paidOutAt) paidOutAtIso = new Date(m.paidOutAt).toISOString();

        let payerName = m.paidByMemberName;
        if (!payerName || payerName === "Thành viên" || payerName === "Quản lý nhóm") {
          if (m.paidByMemberId && membersMap.has(m.paidByMemberId)) {
            payerName = membersMap.get(m.paidByMemberId).name;
          } else if (m.payoutRecipientName && m.payoutRecipientName !== "Thành viên" && m.payoutRecipientName !== "Quản lý nhóm") {
            payerName = m.payoutRecipientName;
          } else if (m.paidByMemberId) {
            payerName = "Thành viên #" + m.paidByMemberId.slice(0, 6);
          } else {
            payerName = managerName || m.payoutRecipientName || "Quản lý nhóm";
          }
        }

        const baseGross = getMatchGrossAmount(m);
        // A later settle from the group screen only replaces payoutNote; hide stale transfer data.
        const hasTransfer = Boolean(m.payoutTransferMemo && String(m.payoutNote || "").includes(m.payoutTransferMemo));
        history.push({
          id: d.id,
          groupId: gid,
          groupName: gName,
          date: dateIso,
          venueName: m.venueName || null,
          totalAmount: baseGross,
          grossAmount: m.payoutGrossAmount !== undefined ? m.payoutGrossAmount : baseGross,
          payerShareAmount: m.payoutPayerShareAmount || 0,
          netPayoutAmount: m.payoutNetAmount !== undefined ? m.payoutNetAmount : baseGross,
          paidByMemberId: m.paidByMemberId || null,
          paidByMemberName: payerName,
          paidByName: payerName,
          recipientName: m.payoutRecipientName || payerName,
          paidOutAt: paidOutAtIso,
          paidOutBy: m.paidOutBy || null,
          payoutNote: m.payoutNote || null,
          payoutTransferMemo: hasTransfer ? m.payoutTransferMemo : null,
          payoutTransferTotal: hasTransfer ? m.payoutTransferTotal ?? null : null,
          payoutTransferCount: hasTransfer ? m.payoutTransferCount ?? null : null,
          isRecipientCurrentUser: isCurrentCallerPayer,
          isManagedByCurrentUser: managesThisGroup,
        });
      });
    }

    // Sort by paidOutAt descending
    history.sort((a, b) => {
      const tA = a.paidOutAt ? new Date(a.paidOutAt).getTime() : 0;
      const tB = b.paidOutAt ? new Date(b.paidOutAt).getTime() : 0;
      return tB - tA;
    });

    const parsedLimit = Math.min(Math.max(1, Number(limit) || 50), 100);
    const slicedHistory = history.slice(0, parsedLimit);

    // Enrich returned history items with live share collection status so early
    // reimbursements clearly show whether members have finished paying.
    if (slicedHistory.length > 0) {
      const sharesSnaps = await Promise.all(
        slicedHistory.map((item) => db.collection(`matches/${item.id}/shares`).get())
      );
      slicedHistory.forEach((item, idx) => {
        const shares = sharesSnaps[idx].docs.map((sDoc) => sDoc.data());
        const summary = summarizeMatchShares({ shares });
        item.totalSharesCount = shares.length;
        item.pendingSharesCount = summary.pendingSharesCount;
        item.paidSharesCount = summary.paidSharesCount;
        item.pendingShareAmount = summary.pendingShareAmount;
        item.collectedAmount = summary.collectedAmount;
        item.payosCollectedAmount = summary.payosCollectedAmount;
        item.manualCashAmount = summary.manualCashAmount;
        item.isFullyCollected = summary.isFullyCollected;
      });
    }

    res.json({ history: slicedHistory });
  }));

  return router;
}
module.exports = { createPlatformRouter };
