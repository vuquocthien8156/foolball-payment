const express = require("express");
const { createAuthMiddleware } = require("./auth");

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch((error) => {
  console.error("[payos-reconcile]", error);
  res.status(500).json({ error: "INTERNAL_ERROR" });
});

const ALLOWED_DAYS = [7, 30, 90];
const MAX_PAYOS_LOOKUPS = 150;
const LOOKUP_CONCURRENCY = 5;

const toIso = (value) => (value?.toDate ? value.toDate().toISOString() : (value || null));
const orderAmount = (order) => Math.round(Number(order.totalAmount ?? order.amount) || 0);

// Run async work over items with a small concurrency limit (PayOS rate limits).
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

const pickTransaction = (t) => ({
  amount: Number(t?.amount) || 0,
  reference: t?.reference || "",
  description: t?.description || "",
  transactionDateTime: t?.transactionDateTime || null,
  counterAccountName: t?.counterAccountName || null,
  counterAccountNumber: t?.counterAccountNumber || null,
  counterAccountBankName: t?.counterAccountBankName || null,
});

const matchIdFromSharePath = (path) => {
  const parts = String(path || "").split("/");
  return parts[0] === "matches" && parts.length >= 4 ? parts[1] : null;
};

// PayOS code 101 = "payment link not found": our order was saved but link creation failed,
// so nobody could pay it through PayOS.
const PAYOS_LINK_NOT_FOUND = "101";

// Decide the issue for one order. `payos` is the PayOS payment link (or null when not looked up).
function classifyOrder({ localStatus, amount, payos, payosError, payosNoLink, shareProblems }) {
  if (payosNoLink && localStatus !== "PAID") return "NO_LINK";
  if (payosError) return "PAYOS_ERROR";
  if (localStatus === "PAID") return shareProblems.length > 0 ? "SHARE_UNPAID" : "OK";
  if (!payos) return "OK";
  if (payos.status === "PAID") return "UNRECORDED";
  const paid = Number(payos.amountPaid) || 0;
  if (payos.status === "UNDERPAID" || (paid > 0 && paid < amount)) return "UNDERPAID";
  return "OK";
}

function createPayosReconcileRouter({ db, auth, getPayosPaymentRequest, recordPayment }) {
  const router = express.Router();
  const { requireUser } = createAuthMiddleware({ db, auth });
  // Group managers may have no platformAccounts doc, so access comes from managed groups only.
  router.use(requireUser);

  // null = every group (super admin). Same rules as resolveGroupRole in auth.js.
  const loadManagedGroupIds = async (req) => {
    const ids = new Set();
    const account = await db.collection("platformAccounts").doc(req.uid).get();
    if (account.exists) {
      if (account.data().status !== "active") return ids;
      if (account.data().role === "owner") return null;
    }
    const [owned, co] = await Promise.all([
      db.collection("groups").where("ownerUid", "==", req.uid).get(),
      db.collection("groupMembers").where("uid", "==", req.uid).get(),
    ]);
    owned.docs.forEach((d) => ids.add(d.id));
    co.docs.forEach((d) => {
      if (["manager", "admin"].includes(d.data().role)) ids.add(d.data().groupId);
    });
    return ids;
  };
  const canManage = (managed, groupId) => managed === null || (groupId && managed.has(groupId));

  router.get("/reconcile", wrap(async (req, res) => {
    const days = ALLOWED_DAYS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const groupId = typeof req.query.groupId === "string" && req.query.groupId ? req.query.groupId : null;
    const memberId = typeof req.query.memberId === "string" && req.query.memberId ? req.query.memberId : null;

    const managed = await loadManagedGroupIds(req);
    if (groupId && !canManage(managed, groupId)) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
    if (managed !== null && managed.size === 0) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });

    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const snap = await db.collection("paymentRequests").where("createdAt", ">=", since).get();
    let orders = snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((o) => canManage(managed, o.groupId))
      .filter((o) => !groupId || o.groupId === groupId)
      .filter((o) => !memberId || o.memberId === memberId || (Array.isArray(o.memberIds) && o.memberIds.includes(memberId)));
    orders.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

    // PayOS lookups only where our side is not PAID yet (newest first, capped).
    const needLookup = orders.filter((o) => o.status !== "PAID");
    const lookupList = needLookup.slice(0, MAX_PAYOS_LOOKUPS);
    const truncated = needLookup.length > lookupList.length;
    const payosByOrder = new Map();
    await mapLimit(lookupList, LOOKUP_CONCURRENCY, async (o) => {
      try {
        payosByOrder.set(o.id, { link: await getPayosPaymentRequest(Number(o.orderCode || o.id)) });
      } catch (error) {
        if (String(error?.code) === PAYOS_LINK_NOT_FOUND) {
          payosByOrder.set(o.id, { noLink: true });
          return;
        }
        console.warn("[payos-reconcile] lookup failed", o.id, error?.code || "", error?.message || error);
        payosByOrder.set(o.id, { error: error?.message || "PAYOS_LOOKUP_FAILED" });
      }
    });
    // Orders we did not look up are left out, so the list never shows a fake "OK".
    const skipped = new Set(needLookup.slice(MAX_PAYOS_LOOKUPS).map((o) => o.id));
    orders = orders.filter((o) => !skipped.has(o.id));

    // Share check for locally PAID match orders.
    const sharePaths = [...new Set(orders.filter((o) => o.status === "PAID").flatMap((o) => o.sharePaths || []))];
    const shareDocs = sharePaths.length ? await db.getAll(...sharePaths.map((p) => db.doc(p))) : [];
    const shareByPath = new Map(shareDocs.map((d) => [d.ref?.path || "", d]));
    sharePaths.forEach((p, i) => { if (!shareByPath.has(p)) shareByPath.set(p, shareDocs[i]); });

    // Names: members, groups, match dates.
    const memberIds = [...new Set(orders.map((o) => o.memberId).filter(Boolean))];
    const groupIds = [...new Set(orders.map((o) => o.groupId).filter(Boolean))];
    const matchIds = [...new Set(orders.flatMap((o) => (o.sharePaths || []).map(matchIdFromSharePath)).filter(Boolean))];
    const [memberDocs, groupDocs, matchDocs] = await Promise.all([
      memberIds.length ? db.getAll(...memberIds.map((id) => db.collection("members").doc(id))) : [],
      groupIds.length ? db.getAll(...groupIds.map((id) => db.collection("groups").doc(id))) : [],
      matchIds.length ? db.getAll(...matchIds.map((id) => db.collection("matches").doc(id))) : [],
    ]);
    const nameOf = (docs, ids) => new Map(ids.map((id, i) => [id, docs[i]?.exists ? docs[i].data() : null]));
    const members = nameOf(memberDocs, memberIds);
    const groups = nameOf(groupDocs, groupIds);
    const matches = nameOf(matchDocs, matchIds);

    const rows = orders.map((o) => {
      const amount = orderAmount(o);
      const lookup = payosByOrder.get(o.id);
      const link = lookup?.link || null;
      const shareProblems = o.status === "PAID"
        ? (o.sharePaths || []).flatMap((p) => {
          const doc = shareByPath.get(p);
          if (!doc?.exists) return [{ path: p, matchId: matchIdFromSharePath(p), problem: "MISSING" }];
          return doc.data().status === "PAID" ? [] : [{ path: p, matchId: matchIdFromSharePath(p), problem: "NOT_PAID", amount: doc.data().amount || 0 }];
        })
        : [];
      const member = members.get(o.memberId);
      return {
        orderCode: Number(o.orderCode || o.id),
        groupId: o.groupId || null,
        groupName: groups.get(o.groupId)?.name || o.groupId || "",
        memberId: o.memberId || null,
        memberName: member?.nickname || member?.name || "",
        kind: o.kind === "shared_bills" ? "shared_bills" : "match",
        amount,
        localStatus: o.status || "PENDING",
        payosStatus: link?.status || null,
        amountPaid: link ? Number(link.amountPaid) || 0 : null,
        transactions: (link?.transactions || []).map(pickTransaction),
        payosError: lookup?.error || null,
        createdAt: toIso(o.createdAt),
        paidAt: toIso(o.paidAt),
        matches: [...new Set((o.sharePaths || []).map(matchIdFromSharePath).filter(Boolean))]
          .map((id) => ({ id, date: toIso(matches.get(id)?.date) })),
        shareProblems,
        issue: classifyOrder({ localStatus: o.status, amount, payos: link, payosError: lookup?.error, payosNoLink: lookup?.noLink, shareProblems }),
      };
    });

    res.json({ days, rows, truncated, lookedUp: lookupList.length });
  }));

  router.post("/reconcile/:orderCode/record", wrap(async (req, res) => {
    const orderCode = Number(req.params.orderCode);
    if (!Number.isInteger(orderCode) || orderCode <= 0) return res.status(400).json({ error: "INVALID_ORDER_CODE" });
    const snap = await db.collection("paymentRequests").doc(String(orderCode)).get();
    if (!snap.exists) return res.status(404).json({ error: "PAYMENT_NOT_FOUND" });
    const order = snap.data();
    const managed = await loadManagedGroupIds(req);
    if (!canManage(managed, order.groupId)) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
    if (order.status === "PAID") return res.json({ success: true, status: "PAID", alreadyPaid: true });

    // Shares recalculated after payment: the stored share docs are gone, so verify cannot mark them.
    if (Array.isArray(order.sharePaths) && order.sharePaths.length) {
      const docs = await db.getAll(...order.sharePaths.map((p) => db.doc(p)));
      if (docs.some((d) => !d.exists)) return res.status(409).json({ error: "SHARES_CHANGED" });
    }

    const result = await recordPayment(orderCode);
    if (result.status >= 400) return res.status(result.status).json(result.body);
    if (result.body?.status !== "PAID") return res.status(409).json({ error: "PAYOS_NOT_PAID", payosStatus: result.body?.status || null });
    res.json({ success: true, status: "PAID" });
  }));

  return router;
}

module.exports = { createPayosReconcileRouter, classifyOrder };
