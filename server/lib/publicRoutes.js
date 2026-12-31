const express = require("express");
const { groupIdOf, isValidGroupId, groupKindOf } = require("./groups");

const validId = (value) => typeof value === "string" && value.length > 0 && value !== "." && value !== ".." && !value.includes("/");
const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };

function parseDeviceDetails(userAgent = "", screen = "", platform = "") {
  let model = "Thiết bị không xác định";
  const ua = String(userAgent);
  const scr = String(screen);

  if (/iPhone/i.test(ua)) {
    if (scr.includes("430x932") || scr.includes("932x430")) {
      model = "iPhone 15 Pro Max / 15 Plus / 14 Pro Max";
    } else if (scr.includes("393x852") || scr.includes("852x393")) {
      model = "iPhone 15 Pro / 15 / 14 Pro";
    } else if (scr.includes("390x844") || scr.includes("844x390")) {
      model = "iPhone 14 / 13 / 13 Pro / 12";
    } else if (scr.includes("414x896") || scr.includes("896x414")) {
      model = "iPhone 11 / XR / XS Max";
    } else if (scr.includes("375x812") || scr.includes("812x375")) {
      model = "iPhone 13 mini / 12 mini / X / XS";
    } else if (scr.includes("375x667") || scr.includes("667x375")) {
      model = "iPhone SE / 8 / 7";
    } else {
      model = "iPhone (iOS)";
    }
  } else if (/iPad/i.test(ua)) {
    model = "iPad (iPadOS)";
  } else if (/Android/i.test(ua)) {
    const match = ua.match(/;\s*([^;)]+?)\s+Build\//i) || ua.match(/\(([^;)]+);\s*Android/i);
    const rawModel = match ? match[1].replace(/Linux;\s*/i, "").trim() : "";
    if (rawModel) {
      model = `Android (${rawModel})`;
    } else {
      model = "Điện thoại Android";
    }
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    model = "Máy tính MacBook (macOS)";
  } else if (/Windows/i.test(ua)) {
    model = "Máy tính Windows";
  } else if (/Linux/i.test(ua)) {
    model = "Máy tính Linux";
  }

  return model;
}

function toIso(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000).toISOString();
  if (typeof value._seconds === "number") return new Date(value._seconds * 1000).toISOString();
  if (typeof value === "string") return value;
  return null;
}

function maskDigits(value, visibleEnd = 4) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, "");
  if (!s) return null;
  if (s.length <= visibleEnd) return `****${s}`;
  return `****${s.slice(-visibleEnd)}`;
}

function maskReference(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length <= 10) return s;
  return `${s.slice(0, 4)}****${s.slice(-3)}`;
}

function sanitizeShareWebhook(webhook) {
  if (!webhook || typeof webhook !== "object") return null;
  return {
    orderCode: webhook.orderCode != null ? String(webhook.orderCode) : null,
    orderAmountVnd: Number(webhook.amount) > 0 ? Math.round(Number(webhook.amount)) : null,
    reference: maskReference(webhook.reference),
    transactionDateTime: webhook.transactionDateTime ? String(webhook.transactionDateTime) : null,
    description: webhook.description ? String(webhook.description).slice(0, 140) : null,
    bankName: webhook.counterAccountBankName ? String(webhook.counterAccountBankName).slice(0, 80) : null,
    maskedAccount: maskDigits(webhook.counterAccountNumber || webhook.accountNumber, 4),
  };
}

function isOnlineMethodValue(value) {
  const m = String(value || "").toLowerCase();
  return m === "online" || m === "payos" || m === "gateway";
}

function normalizeGatewayActor(actorName) {
  if (!actorName) return null;
  const s = String(actorName).trim();
  if (!s) return null;
  if (/^payos\s*gateway$/i.test(s)) return "Online Gateway";
  return s;
}

function classifyShareMethod(share) {
  if (share?.paidMethod === "SYSTEM_AUTO") return "SYSTEM_AUTO";
  if (isOnlineMethodValue(share?.paidMethod) || isOnlineMethodValue(share?.channel)) return "ONLINE";
  return "MANUAL";
}

function classifyBillMethod(allocation, latestEvent) {
  if (allocation?.state === "covered_by_payer") return "SYSTEM_AUTO";
  if (isOnlineMethodValue(latestEvent?.method)) return "ONLINE";
  return "MANUAL";
}

function createPublicRouter({ db, auth, FieldValue, Timestamp, onMemberAction }) {
  const router = express.Router();
  const optionalUser = auth ? require("./auth").createAuthMiddleware({ db, auth }).optionalUser : (req, _res, next) => { req.uid = req.uid || null; next(); };
  const route = (handler) => async (req, res) => {
    try {
      if (!isValidGroupId(req.params.groupId)) reject(400, "INVALID_GROUP");
      res.json(await handler(req));
    } catch (error) {
      res.status(error.status || 500).json({ error: error.status ? error.message : "INTERNAL_ERROR" });
    }
  };
  const inGroup = (gid, operation) => db.runTransaction(async (transaction) => {
    const group = await transaction.get(db.collection("groups").doc(gid));
    if (!group.exists) reject(404, "NOT_FOUND");
    if (group.data().status !== "active") reject(403, "GROUP_INACTIVE");
    if (groupKindOf(group.data()) !== "sports") reject(400, "SPORTS_NOT_SUPPORTED");
    return operation(transaction);
  });
  const checkRecord = (snapshot, gid) => {
    if (!snapshot.exists) reject(404, "NOT_FOUND");
    if (groupIdOf(snapshot.data()) !== gid) reject(409, "MIXED_GROUP");
    return snapshot.data();
  };

  // Per-group PWA manifest so "Install app" on /g/{gid}/public opens that group,
  // not the legacy /pay start_url (which falls back to the default group).
  // Never fails: on any error it still returns a usable manifest.
  router.get("/:groupId/manifest.webmanifest", async (req, res) => {
    const gid = req.params.groupId;
    const valid = isValidGroupId(gid);
    let name = "Bún Pay";
    if (valid) {
      try {
        const group = await db.collection("groups").doc(gid).get();
        if (group.exists && group.data().status === "active" && group.data().name) name = String(group.data().name);
      } catch (error) {
        console.error("manifest group lookup failed", error);
      }
    }
    const startUrl = valid ? `/g/${encodeURIComponent(gid)}/public` : "/pay";
    res.set("Content-Type", "application/manifest+json; charset=utf-8");
    res.set("Cache-Control", "public, max-age=300");
    res.status(200).send(JSON.stringify({
      name,
      short_name: name.length > 12 ? name.slice(0, 12) : name,
      description: "Nền tảng quản lý chi tiêu, chia tiền nhóm và hoá đơn dùng chung thông minh",
      id: startUrl,
      start_url: startUrl,
      scope: "/",
      display: "standalone",
      orientation: "portrait-primary",
      theme_color: "#18181b",
      background_color: "#18181b",
      icons: [
        { src: "/pwa-192x192.png", sizes: "192x192", type: "image/png" },
        { src: "/pwa-512x512.png", sizes: "512x512", type: "image/png" },
        { src: "/pwa-512x512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
      ],
    }));
  });

  router.post("/:groupId/attendance", optionalUser, route(async (req) => {
    const { matchId, memberId, action, deviceId, screen, platform, actorMemberId } = req.body || {};
    if (!validId(matchId) || !validId(memberId) || !["attending", "not_attending"].includes(action)) reject(400, "INVALID_ATTENDANCE");
    const groupId = req.params.groupId;
    const clientIp = (req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    const userAgent = req.get("User-Agent") || "";
    const deviceModel = parseDeviceDetails(userAgent, screen, platform);

    let callerLinkedMemberId = null;
    let callerAccountName = null;
    if (req.uid) {
      const [accSnap, linkedSnap] = await Promise.all([
        db.collection("platformAccounts").doc(req.uid).get(),
        db.collection("members").where("accountUid", "==", req.uid).get(),
      ]);
      if (accSnap.exists) callerAccountName = accSnap.data().displayName || accSnap.data().username || null;
      const inGroupMember = linkedSnap.docs.find((d) => groupIdOf(d.data()) === groupId);
      if (inGroupMember) callerLinkedMemberId = inGroupMember.id;
    }

    const result = await inGroup(groupId, async (transaction) => {
      const groupSnap = await transaction.get(db.collection("groups").doc(groupId));
      if (groupSnap.exists && groupSnap.data().requireLoginForActions && !req.uid) {
        reject(401, "LOGIN_REQUIRED");
      }
      const matchRef = db.collection("matches").doc(matchId);
      const attendanceRef = matchRef.collection("attendance").doc(memberId);
      const notAttendanceRef = matchRef.collection("not_attending").doc(memberId);
      const refs = [matchRef, db.collection("members").doc(memberId), attendanceRef, notAttendanceRef];
      const validActorId = validId(actorMemberId) ? actorMemberId : callerLinkedMemberId;
      if (validActorId) refs.push(db.collection("members").doc(validActorId));

      const snaps = await transaction.getAll(...refs);
      const [matchSnap, memberSnap, attendance, notAttendance] = snaps.slice(0, 4);
      const actorSnap = validActorId && snaps[4] ? snaps[4] : null;

      const match = checkRecord(matchSnap, groupId);
      const member = checkRecord(memberSnap, groupId);
      const actorName = (actorSnap?.exists ? actorSnap.data().name : null) || callerAccountName;
      const isProxyAction = Boolean(validActorId && validActorId !== memberId);

      if (match.status !== "PENDING") reject(409, "MATCH_NOT_PENDING");
      if ((action === "attending" && attendance.exists) || (action === "not_attending" && notAttendance.exists)) return { skipped: true, actions: [] };
      const memberName = member.name || "Một thành viên";
      const record = { timestamp: Timestamp.now(), memberName, userAgent };
      transaction.set(action === "attending" ? attendanceRef : notAttendanceRef, record);
      transaction.delete(action === "attending" ? notAttendanceRef : attendanceRef);
      const logType = action === "attending" ? "ATTEND" : attendance.exists ? "CANCEL_ATTEND" : "NOT_ATTEND";
      const logData = {
        memberId,
        memberName,
        userAgent,
        timestamp: FieldValue.serverTimestamp(),
        type: logType,
      };
      if (req.uid) {
        logData.actorAccountUid = req.uid;
        if (validActorId) logData.actorMemberId = validActorId;
        if (actorName) logData.actorName = actorName;
        logData.isProxyAction = isProxyAction;
      }
      if (deviceId) {
        logData.deviceId = typeof deviceId === "string" ? deviceId.slice(0, 64) : null;
        logData.deviceModel = deviceModel;
        if (screen) logData.screen = typeof screen === "string" ? screen.slice(0, 32) : null;
        if (clientIp) logData.clientIp = clientIp;
        if (validActorId) {
          logData.actorMemberId = validActorId;
          logData.actorName = actorName;
          logData.isProxyAction = isProxyAction;
        }
      }
      transaction.set(matchRef.collection("attendanceLog").doc(), logData);
      // Preserve the existing logs: CANCEL_NOT_ATTEND is a notification action only.
      const actions = action === "attending" && notAttendance.exists ? ["CANCEL_NOT_ATTEND", "ATTEND"] : [logType];
      return { skipped: false, actions, match, memberName };
    });
    for (const action of result.actions) {
      try {
        await onMemberAction({ groupId, matchId, memberId, memberName: result.memberName, match: result.match, action });
      } catch {
        // Attendance already committed; notification failures must not fail the public write.
        console.error("Failed to notify attendance action");
      }
    }
    return { success: true, skipped: result.skipped };
  }));

  router.post("/:groupId/auto-attendance", route(async (req) => {
    const { memberId, enabled } = req.body || {};
    if (!validId(memberId) || typeof enabled !== "boolean") reject(400, "INVALID_AUTO_ATTENDANCE");
    await inGroup(req.params.groupId, async (transaction) => {
      const ref = db.collection("members").doc(memberId);
      checkRecord(await transaction.get(ref), req.params.groupId);
      transaction.update(ref, { autoAttendance: enabled });
    });
    return { success: true };
  }));

  router.post("/:groupId/notification-token", route(async (req) => {
    const { token, memberId } = req.body || {};
    if (!validId(token) || (memberId != null && !validId(memberId))) reject(400, "INVALID_TOKEN");
    const groupId = req.params.groupId;
    await inGroup(groupId, async (transaction) => {
      const tokenRef = db.collection("notificationTokens").doc(token);
      const stored = await transaction.get(tokenRef);
      if (stored.exists) checkRecord(stored, groupId);
      const memberRef = memberId ? db.collection("members").doc(memberId) : null;
      if (memberRef) checkRecord(await transaction.get(memberRef), groupId);
      transaction.set(tokenRef, { token, groupId, memberId: memberId || null,
        updatedAt: FieldValue.serverTimestamp(), userAgent: req.get("User-Agent") || "" }, { merge: true });
      if (memberRef) transaction.set(memberRef, { fcmToken: token, fcmTokenUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    return { success: true };
  }));

  router.delete("/:groupId/notification-token", route(async (req) => {
    const { token } = req.body || {};
    if (!validId(token)) reject(400, "INVALID_TOKEN");
    const groupId = req.params.groupId;
    await inGroup(groupId, async (transaction) => {
      const tokenRef = db.collection("notificationTokens").doc(token);
      const stored = await transaction.get(tokenRef);
      if (!stored.exists) return;
      const data = checkRecord(stored, groupId);
      const memberRef = data.memberId ? db.collection("members").doc(data.memberId) : null;
      const member = memberRef ? checkRecord(await transaction.get(memberRef), groupId) : null;
      transaction.delete(tokenRef);
      if (member?.fcmToken === token) transaction.set(memberRef, { fcmToken: null, fcmTokenUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    return { success: true };
  }));

  router.get("/:groupId/shared-bills", route(async (req) => {
    const gid = req.params.groupId;
    const group = await db.collection("groups").doc(gid).get();
    if (!group.exists) reject(404, "GROUP_NOT_FOUND");
    if (group.data().status !== "active") reject(403, "GROUP_INACTIVE");
    const [billsSnap, payoutSnap, membersSnap] = await Promise.all([
      db.collection(`groups/${gid}/bills`).where("state", "==", "open").limit(5).get(),
      db.doc(`groups/${gid}/settings/payout`).get(),
      db.collection("members").where("groupId", "==", gid).get(),
    ]);
    const payout = payoutSnap.exists ? payoutSnap.data() : null;
    const members = [];
    const inactiveMemberIds = [];
    for (const mDoc of membersSnap.docs) {
      const mData = mDoc.data();
      if (mData.inactive) {
        inactiveMemberIds.push(mDoc.id);
      } else if (mData.name) {
        members.push({ id: mDoc.id, name: String(mData.name) });
      }
    }
    members.sort((a, b) => a.name.localeCompare(b.name));
    const bills = await Promise.all(billsSnap.docs.map(async (bDoc) => {
      const bData = bDoc.data();
      const aSnap = await bDoc.ref.collection("allocations").get();
      return {
        id: bDoc.id,
        title: bData.title,
        amountVnd: bData.amountVnd,
        billingDate: bData.billingDate,
        dueDate: bData.dueDate,
        providerPayerMemberId: bData.providerPayerMemberId,
        allocations: aSnap.docs.map((a) => ({ id: a.id, ...a.data() })),
      };
    }));
    return {
      group: {
        name: group.data().name,
        kind: group.data().kind,
        requireLoginForActions: Boolean(group.data().requireLoginForActions),
      },
      bills,
      members,
      inactiveMemberIds,
      payout: payout ? {
        bankBin: payout.bankBin,
        bankName: payout.bankName,
        accountNumber: payout.accountNumber,
        accountHolder: payout.accountHolder,
        qrCodeUrl: payout.qrCodeUrl,
      } : null,
    };
  }));

  router.get("/:groupId/member-payment-history", route(async (req) => {
    const gid = req.params.groupId;
    const rawIds = [
      ...(typeof req.query.memberId === "string" ? [req.query.memberId] : []),
      ...(typeof req.query.memberIds === "string" ? req.query.memberIds.split(",") : []),
    ]
      .map((s) => s.trim())
      .filter(Boolean);
    const memberIds = [...new Set(rawIds)];
    if (memberIds.length === 0 || memberIds.length > 20 || memberIds.some((id) => !validId(id))) {
      reject(400, "INVALID_MEMBER");
    }

    const groupSnap = await db.collection("groups").doc(gid).get();
    if (!groupSnap.exists) reject(404, "GROUP_NOT_FOUND");
    const groupData = groupSnap.data();
    if (groupData.status !== "active") reject(403, "GROUP_INACTIVE");
    const kind = groupKindOf(groupData);

    if (kind === "shared_bills") {
      const memberSet = new Set(memberIds);
      const billsSnap = await db.collection(`groups/${gid}/bills`).limit(100).get();
      const items = [];

      await Promise.all(billsSnap.docs.map(async (billDoc) => {
        const bill = billDoc.data();
        const [allocSnap, eventsSnap] = await Promise.all([
          billDoc.ref.collection("allocations").get(),
          billDoc.ref.collection("events").get(),
        ]);

        const memberEvents = eventsSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((ev) => memberSet.has(ev.memberId))
          .sort((a, b) => (toIso(b.createdAt) || "").localeCompare(toIso(a.createdAt) || ""));

        for (const aDoc of allocSnap.docs) {
          const alloc = aDoc.data();
          if (!memberSet.has(alloc.memberId)) continue;
          if (!["paid", "covered_by_payer"].includes(alloc.state)) continue;

          const allocEvents = memberEvents.filter((ev) => ev.memberId === alloc.memberId);
          const latestPayEvent = allocEvents.find((ev) => ["confirm", "online", "payos", "paid"].includes(String(ev.type || "").toLowerCase())) || allocEvents[0] || null;
          const method = classifyBillMethod(alloc, latestPayEvent);
          const paidAt = toIso(alloc.paidAt) || toIso(latestPayEvent?.createdAt) || null;
          const rawRef = latestPayEvent?.transferReference || null;

          const rawOrderCode = alloc.orderCode ?? alloc.payosOrderCode ?? null;
          const orderCode = method === "ONLINE"
            ? (rawRef ? String(rawRef) : (rawOrderCode != null ? String(rawOrderCode) : null))
            : null;
          items.push({
            id: `${billDoc.id}:${aDoc.id}`,
            source: "bill",
            title: bill.title || "Khoản thu",
            subtitle: bill.billingDate || bill.dueDate || null,
            billId: billDoc.id,
            dateIso: bill.billingDate || bill.dueDate || paidAt,
            memberId: alloc.memberId,
            memberName: alloc.name || "",
            amountVnd: Math.round(Number(alloc.amountVnd) || 0),
            status: alloc.state === "covered_by_payer" ? "COVERED" : "PAID",
            method,
            paidAt,
            paidByName: alloc.paidByName || (method === "ONLINE" ? "Online Gateway" : method === "SYSTEM_AUTO" ? "Payer Offset" : "Admin"),
            paidByAccountUid: alloc.paidByAccountUid || null,
            paidByMemberId: alloc.paidByMemberId || null,
            isPaidOnBehalf: Boolean((alloc.paidByMemberId && alloc.paidByMemberId !== alloc.memberId) || (alloc.paidByAccountUid && latestPayEvent?.paidByAccountUid)),
            paidReason: latestPayEvent?.note || null,
            proof: {
              orderCode,
              reference: rawRef ? maskReference(rawRef) : null,
              note: latestPayEvent?.note || null,
              totalAmountVnd: Math.round(Number(bill.amountVnd) || 0),
            },
            history: allocEvents.map((ev) => ({
              status: String(ev.type || "").toUpperCase(),
              method: isOnlineMethodValue(ev.method) ? "ONLINE" : (String(ev.method || "").toUpperCase() || method),
              reason: ev.note || null,
              actorName: isOnlineMethodValue(ev.method) ? "Online Gateway" : "Admin",
              timestamp: toIso(ev.createdAt),
            })),
          });
        }
      }));

      items.sort((a, b) => (b.paidAt || b.dateIso || "").localeCompare(a.paidAt || a.dateIso || ""));
      const paidTotalVnd = items.reduce((sum, it) => sum + it.amountVnd, 0);
      return {
        kind: "shared_bills",
        summary: { paidCount: items.length, paidTotalVnd },
        items,
      };
    }

    // Sports group: read PAID shares belonging to this group and sanitize proofs.
    const sharesSnap = await db.collectionGroup("shares")
      .where("memberId", "in", memberIds)
      .where("status", "==", "PAID")
      .get();

    const rawShares = [];
    const matchIdSet = new Set();
    for (const sDoc of sharesSnap.docs) {
      const share = sDoc.data();
      const parts = sDoc.ref.path.split("/");
      if (parts[0] !== "matches" || parts.length < 4) continue;
      const matchId = parts[1];
      rawShares.push({ id: sDoc.id, matchId, share });
      matchIdSet.add(matchId);
    }

    const matchIds = [...matchIdSet];
    const matchMap = new Map();
    const payerIds = new Set(memberIds);
    if (matchIds.length > 0) {
      const matchSnaps = await db.getAll(...matchIds.map((id) => db.collection("matches").doc(id)));
      for (const mSnap of matchSnaps) {
        if (!mSnap.exists) continue;
        const mData = mSnap.data();
        if (groupIdOf(mData) !== gid) continue;
        matchMap.set(mSnap.id, mData);
        if (mData.paidByMemberId && validId(mData.paidByMemberId)) payerIds.add(mData.paidByMemberId);
      }
    }

    const memberNameMap = new Map();
    const allLookupIds = [...payerIds];
    if (allLookupIds.length > 0) {
      // Chunk getAll safely
      const memberSnaps = await db.getAll(...allLookupIds.map((id) => db.collection("members").doc(id)));
      for (const memSnap of memberSnaps) {
        if (memSnap.exists && groupIdOf(memSnap.data()) === gid) {
          memberNameMap.set(memSnap.id, memSnap.data().name || "");
        }
      }
    }

    const items = [];
    const orderCounts = new Map();
    for (const { id: shareId, matchId, share } of rawShares) {
      const match = matchMap.get(matchId);
      if (!match) continue;
      const method = classifyShareMethod(share);
      const webhookProof = sanitizeShareWebhook(share.meta?.webhook);
      const rawOrderCode = share.orderCode ?? share.payosOrderCode ?? null;
      const orderCode = webhookProof?.orderCode || (method === "ONLINE" && rawOrderCode != null ? String(rawOrderCode) : null);
      if (orderCode) {
        orderCounts.set(orderCode, (orderCounts.get(orderCode) || 0) + 1);
      }
      const matchDateIso = toIso(match.date) || toIso(match.createdAt) || null;
      const paidAt = toIso(share.paidAt) || null;
      const grossAmount = Array.isArray(match.expenseItems) && match.expenseItems.length > 0
        ? match.expenseItems.filter((e) => e.type !== "SUBSIDY").reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
        : (Number(match.totalAmount) || 0);
      const rawHistory = Array.isArray(share.paymentHistory) ? share.paymentHistory : [];

      items.push({
        id: `${matchId}:${shareId}`,
        source: "match",
        title: match.title || null,
        matchId,
        dateIso: matchDateIso,
        memberId: share.memberId,
        memberName: memberNameMap.get(share.memberId) || "",
        amountVnd: Math.round(Number(share.amount) || 0),
        status: "PAID",
        method,
        paidAt,
        paidByName: normalizeGatewayActor(share.paidByName) || (method === "ONLINE" ? "Online Gateway" : null),
        paidByAccountUid: share.paidByAccountUid || null,
        paidByMemberId: share.paidByMemberId || null,
        isPaidOnBehalf: Boolean(share.paidByMemberId && share.paidByMemberId !== share.memberId),
        paidReason: share.paidReason || null,
        proof: {
          orderCode,
          orderAmountVnd: webhookProof?.orderAmountVnd || null,
          reference: webhookProof?.reference || null,
          transactionDateTime: webhookProof?.transactionDateTime || null,
          description: webhookProof?.description || null,
          bankName: webhookProof?.bankName || null,
          maskedAccount: webhookProof?.maskedAccount || null,
          frontedByName: match.paidByMemberId ? (memberNameMap.get(match.paidByMemberId) || null) : null,
          totalAmountVnd: grossAmount > 0 ? Math.round(grossAmount) : null,
          payoutSettled: match.payoutStatus === "PAID_OUT",
          payoutTransferMemo: match.payoutTransferMemo || null,
        },
        history: rawHistory
          .map((h) => ({
            status: h?.status ? String(h.status) : "PAID",
            method: isOnlineMethodValue(h?.method) ? "ONLINE" : (h?.method ? String(h.method) : method),
            reason: h?.reason ? String(h.reason) : null,
            actorName: normalizeGatewayActor(h?.actorName),
            timestamp: toIso(h?.timestamp),
          }))
          .sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || "")),
      });
    }

    // Annotate bundled online order count (when multiple shares were paid in 1 transfer).
    for (const item of items) {
      if (item.proof.orderCode) {
        item.proof.bundledCount = orderCounts.get(item.proof.orderCode) || 1;
      }
    }

    items.sort((a, b) => (b.paidAt || b.dateIso || "").localeCompare(a.paidAt || a.dateIso || ""));
    const paidTotalVnd = items.reduce((sum, it) => sum + it.amountVnd, 0);
    return {
      kind: "sports",
      summary: { paidCount: items.length, paidTotalVnd },
      items,
    };
  }));

  return router;
}

module.exports = { createPublicRouter };
