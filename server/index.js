// Load environment variables from .env file
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { PayOS } = require("@payos/node");
const admin = require("firebase-admin");
const { FieldValue, Timestamp, FieldPath } = require("firebase-admin/firestore");
const axios = require("axios");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const slack = require("./lib/slack");
const cfg = require("./lib/slackConfig");
const { isMuted } = require("./lib/mute");
const { createPlatformRouter } = require("./lib/platformRoutes");
const { createAccountRouter } = require("./lib/accountRoutes");
const { createPayosReconcileRouter } = require("./lib/payosReconcile");
const { settlementRef, applyBankDelta } = require("./lib/settlement");
const { createGroupRouter } = require("./lib/groupRoutes");
const { createPublicRouter } = require("./lib/publicRoutes");
const { createBillRouter } = require("./lib/billRoutes");
const { runScheduledBills } = require("./lib/scheduledBills");
const { createTelegramRouter } = require("./lib/telegramRoutes");
const { createTelegramClient } = require("./lib/telegram");
const { createMemberNotifier } = require("./lib/memberNotifier");
const { createMemberNotifyRouter } = require("./lib/memberNotifyRoutes");
const { deliverBillNotifications, notifySharedBillEvent, billPaidOnlineText } = require("./lib/billNotifications");
const { createAuthMiddleware, resolveGroupRole } = require("./lib/auth");
const { createGroupTargets } = require("./lib/groupTargets");
const {
  resolvePlayerElo,
  loadTeamMemberInfoMap,
  formatTeamsLineupSlack,
  formatTeamsLineupSlackBlocks,
} = require("./lib/elo");
const {
  DEFAULT_GROUP_ID,
  groupIdOf,
  isValidGroupId,
  publicUrlFor,
  getGroupEmoji,
  getSportEmoji,
  getMatchNoun,
} = require("./lib/groups");

// --- Firebase Admin SDK Initialization ---
// Ensure you have the service account key file in the `server` directory
// The SDK will automatically discover the service account credentials from
// the environment when deployed. For local development, set the
// GOOGLE_APPLICATION_CREDENTIALS environment variable.
admin.initializeApp();
console.log("Firebase Admin SDK initialized successfully.");

// --- PayOS Lazy Initialization ---
let _payosInstance = null;
const getPayOS = () => {
  if (!_payosInstance) {
    _payosInstance = new PayOS(
      process.env.PAYOS_CLIENT_ID,
      process.env.PAYOS_API_KEY,
      process.env.PAYOS_CHECKSUM_KEY
    );
  }
  return _payosInstance;
};

const payos = {
  get paymentRequests() {
    return getPayOS().paymentRequests;
  },
  get webhooks() {
    return getPayOS().webhooks;
  },
};

const app = express();
const port = process.env.PORT || 3001;

// --- Middlewares ---
app.use(cors()); // Configure this properly for production
app.use(express.json());

// --- Routes ---

const getClientIp = (req) => {
  const fastly = req.headers?.["fastly-client-ip"];
  if (typeof fastly === "string" && fastly.trim()) return fastly.trim().slice(0, 64);
  const xff = req.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim().slice(0, 64);
  return String(req.ip || "unknown").slice(0, 64);
};

const apiRoutes = express.Router();
apiRoutes.use((req, res, next) => {
  res.on("finish", () => {
    const status = res.statusCode;
    const isSensitive404 = status === 404 && /^\/(payment|notify|teams|platform)(\/|$)/.test(req.path || "");
    if (status !== 401 && status !== 403 && status !== 429 && !isSensitive404) return;
    console.warn(JSON.stringify({
      type: "security_event",
      status,
      method: req.method,
      path: String(req.path || "").slice(0, 160),
      ip: getClientIp(req),
      ua: String(req.headers?.["user-agent"] || "").slice(0, 160),
      uid: req.uid || null,
      ts: new Date().toISOString(),
    }));
  });
  next();
});
const triggerAuth = createAuthMiddleware({ db: admin.firestore(), auth: admin.auth() });
const requireTriggerStaff = async (req, res, next) => {
  try {
    const db = admin.firestore();
    let groupId;
    if (req.path === "/notify/manual") {
      groupId = req.body?.groupId || DEFAULT_GROUP_ID;
    } else {
      const matchId = req.body?.matchId;
      if (typeof matchId !== "string" || !matchId || matchId.includes("/")) return res.status(400).json({ error: "INVALID_MATCH" });
      const match = await db.collection("matches").doc(matchId).get();
      if (!match.exists) return res.status(404).json({ error: "NOT_FOUND" });
      groupId = groupIdOf(match.data());
    }
    if (!isValidGroupId(groupId)) return res.status(400).json({ error: "INVALID_GROUP" });
    if (!await resolveGroupRole(db, req.uid, groupId)) return res.status(403).json({ error: "GROUP_ACCESS_DENIED" });
    req.groupId = groupId;
    next();
  } catch (error) {
    next(error);
  }
};


const chunkArray = (arr, size) =>
  arr.reduce((acc, _, idx) => {
    if (idx % size === 0) acc.push(arr.slice(idx, idx + size));
    return acc;
  }, []);

const { randomBytes, timingSafeEqual } = require("crypto");

const timingSafeEqualStr = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

const createIpRateLimiter = ({ windowMs, max }) => {
  const buckets = new Map();
  return (req) => {
    const key = getClientIp(req);
    const now = Date.now();
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) {
        if (now - v.start >= windowMs) buckets.delete(k);
      }
    }
    let entry = buckets.get(key);
    if (!entry || now - entry.start >= windowMs) {
      entry = { start: now, count: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= max;
  };
};

const paymentLinkLimiter = createIpRateLimiter({ windowMs: 10 * 60 * 1000, max: 40 });
const verifyPaymentLimiter = createIpRateLimiter({ windowMs: 5 * 60 * 1000, max: 300 });
const teamProposeLimiter = createIpRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

const escapeSlackMrkdwn = (text) =>
  String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const toMatchDate = (dateLike) => {
  if (!dateLike) return null;
  if (typeof dateLike.toDate === "function") return dateLike.toDate();
  if (typeof dateLike.seconds === "number") return new Date(dateLike.seconds * 1000);
  if (typeof dateLike._seconds === "number") return new Date(dateLike._seconds * 1000);
  const d = new Date(dateLike);
  return isNaN(d.getTime()) ? null : d;
};

const getMemberNotifier = (db) =>
  createMemberNotifier({
    db,
    FieldValue,
    telegramClient: createTelegramClient({ token: process.env.TELEGRAM_BOT_TOKEN }),
    webBaseUrl: slack.PUBLIC_WEB_URL,
    formatMatchDate: slack.formatMatchDate,
    formatVnd: slack.formatVnd,
  });

const collectGroupTokens = async (groupId) => {
  const db = admin.firestore();
  const tokens = new Set();

  const tokenSnap = await db.collection("notificationTokens").get();
  tokenSnap.forEach((doc) => {
    const data = doc.data();
    if (groupIdOf(data) !== groupId) return;
    const token = data.token || doc.id;
    if (token) tokens.add(token);
  });

  const membersSnap = await db.collection("members").get();
  membersSnap.forEach((doc) => {
    const data = doc.data();
    if (groupIdOf(data) !== groupId) return;
    if (data.fcmToken) tokens.add(data.fcmToken);
  });

  return Array.from(tokens);
};

const cleanUpInvalidTokens = async (invalidTokens = []) => {
  if (invalidTokens.length === 0) return;
  const db = admin.firestore();
  const batch = db.batch();
  invalidTokens.forEach((token) => {
    batch.delete(db.collection("notificationTokens").doc(token));
  });

  for (const chunk of chunkArray(invalidTokens, 10)) {
    const snap = await db
      .collection("members")
      .where("fcmToken", "in", chunk)
      .get();
    snap.forEach((doc) => {
      batch.update(doc.ref, {
        fcmToken: null,
        fcmTokenUpdatedAt: FieldValue.serverTimestamp(),
      });
    });
  }

  await batch.commit();
};

const sendPushToTokens = async (tokens, payload) => {
  if (isMuted()) {
    console.log(`[muted] push ${tokens.length} tokens`);
    return { successCount: 0, failureCount: 0, invalidTokens: 0 };
  }
  const messaging = admin.messaging();
  let successCount = 0;
  let failureCount = 0;
  const invalidTokens = [];

  for (const chunk of chunkArray(tokens, 500)) {
    const response = await messaging.sendEachForMulticast({
      tokens: chunk,
      ...payload,
    });
    successCount += response.successCount;
    failureCount += response.failureCount;
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const code = resp.error?.code || "";
        if (
          code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token"
        ) {
          invalidTokens.push(chunk[idx]);
        }
      }
    });
  }

  if (invalidTokens.length > 0) {
    await cleanUpInvalidTokens(invalidTokens);
  }

  return { successCount, failureCount, invalidTokens: invalidTokens.length };
};

apiRoutes.post("/create-payment-link", async (req, res) => {
  if (!paymentLinkLimiter(req)) {
    return res.status(429).json({ error: "RATE_LIMITED", message: "Too many payment requests. Please try again later." });
  }
  await new Promise((resolve) => triggerAuth.optionalUser(req, res, resolve));
  const groupId = req.body?.groupId || DEFAULT_GROUP_ID;
  if (!isValidGroupId(groupId)) return res.status(400).json({ error: "INVALID_GROUP" });
  const { shareIds, sharePaths, memberId, memberIds, ratings, billAllocations } = req.body || {};
  const dbForAuth = admin.firestore();
  let groupDataForAuth = null;
  try {
    const gSnap = await dbForAuth.collection("groups").doc(groupId).get();
    if (gSnap.exists) groupDataForAuth = gSnap.data();
  } catch {}
  if (groupDataForAuth?.requireLoginForActions && !req.uid) {
    return res.status(401).json({ error: "LOGIN_REQUIRED" });
  }
  let paidByAccountUid = req.uid || null;
  let paidByMemberId = null;
  let paidByName = null;
  if (req.uid) {
    try {
      const [accSnap, linkedSnap] = await Promise.all([
        dbForAuth.collection("platformAccounts").doc(req.uid).get(),
        dbForAuth.collection("members").where("accountUid", "==", req.uid).get(),
      ]);
      if (accSnap.exists) paidByName = accSnap.data().displayName || accSnap.data().username || null;
      const inGroupMember = linkedSnap.docs.find((d) => groupIdOf(d.data()) === groupId);
      if (inGroupMember) {
        paidByMemberId = inGroupMember.id;
        paidByName = inGroupMember.data().name || paidByName;
      }
    } catch {}
  }

  // --- Shared Bills PayOS Checkout (supports single or multi-member pay-on-behalf) ---
  if (Array.isArray(billAllocations) && billAllocations.length > 0) {
    const validId = (id) => typeof id === "string" && id.length > 0 && !id.includes("/");
    if (billAllocations.length > 200 ||
        !billAllocations.every((it) => it && validId(it.billId) && validId(it.allocationId))) {
      return res.status(400).json({ error: "INVALID_BILL_ALLOCATIONS" });
    }
    try {
      const db = admin.firestore();
      const allocRefs = billAllocations.map((it) => db.doc(`groups/${groupId}/bills/${it.billId}/allocations/${it.allocationId}`));
      const allocDocs = await db.getAll(...allocRefs);
      if (allocDocs.some((d) => !d.exists)) {
        return res.status(409).json({ error: "Some bill allocations have changed. Reload and select them again." });
      }
      if (allocDocs.some((d) => d.data().state !== "unpaid" || !Number.isSafeInteger(d.data().amountVnd) || d.data().amountVnd <= 0)) {
        return res.status(409).json({ error: "Selected bill allocations must be unpaid with a positive amount." });
      }
      const uniqueBeneficiaryIds = [...new Set(allocDocs.map((d) => d.data().memberId).filter(validId))];
      const primaryMemberId = validId(memberId) ? memberId : (paidByMemberId || uniqueBeneficiaryIds[0] || null);
      if (!primaryMemberId) {
        return res.status(400).json({ error: "INVALID_BILL_ALLOCATIONS" });
      }
      const totalAmount = allocDocs.reduce((sum, d) => sum + d.data().amountVnd, 0);
      if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
        return res.status(400).json({ error: "Total amount must be positive." });
      }
      const orderCode = Date.now();
      const memberDocs = await db.getAll(...uniqueBeneficiaryIds.map((id) => db.collection("members").doc(id)));
      const beneficiaryNames = memberDocs.map((d) => (d.exists ? d.data().name : "")).filter(Boolean).join(", ");
      const memberName = uniqueBeneficiaryIds.length > 1
        ? `Group ${uniqueBeneficiaryIds.length}`
        : (memberDocs[0]?.exists ? memberDocs[0].data().name : "");
      const removeDiacritics = (str) => {
        return str
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/đ/g, "d")
          .replace(/Đ/g, "D");
      };
      const cleanName = removeDiacritics(memberName)
        .replace(/[^a-zA-Z0-9\s]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const shortCode = String(orderCode).slice(-6);
      const namePart = cleanName.slice(0, 18).trim();
      const description = `${namePart} ${shortCode}`.slice(0, 25);

      const origin = process.env.PAYOS_RETURN_URL
        ? new URL(process.env.PAYOS_RETURN_URL).origin
        : "https://thienbun-payment.web.app";

      const paymentData = {
        orderCode,
        amount: totalAmount,
        description,
        items: [
          {
            name: "Khoan chia tien",
            quantity: 1,
            price: totalAmount,
          },
        ],
        returnUrl: `${origin}/g/${groupId}/public/payment-success`,
        cancelUrl: `${origin}/g/${groupId}/public/payment-cancel`,
      };

      await db.collection("paymentRequests").doc(String(orderCode)).set({
        orderCode,
        groupId,
        memberId: primaryMemberId,
        memberIds: uniqueBeneficiaryIds,
        beneficiaryNames,
        paidByAccountUid,
        paidByMemberId,
        paidByName,
        totalAmount,
        kind: "shared_bills",
        billAllocations,
        status: "PENDING",
        createdAt: FieldValue.serverTimestamp(),
      });

      let paymentLink;
      if (isMuted()) {
        console.log("[muted] payos bill checkout", orderCode);
        paymentLink = { checkoutUrl: `${origin}/g/${groupId}/public/payment-success?orderCode=${orderCode}&status=PAID` };
      } else {
        paymentLink = await payos.paymentRequests.create(paymentData);
      }
      return res.json({
        checkoutUrl: paymentLink.checkoutUrl,
        orderCode,
        amount: totalAmount,
        returnUrl: paymentData.returnUrl,
      });
    } catch (err) {
      console.error("PayOS bill checkout error:", err);
      return res.status(500).json({ error: err.message || "PAYMENT_GATEWAY_ERROR" });
    }
  }

  const isGroupPayment = sharePaths !== undefined || memberIds !== undefined;
  const validId = (id) => typeof id === "string" && id.length > 0 && !id.includes("/");
  const selectedMembers = isGroupPayment ? memberIds : [memberId];
  const selections = isGroupPayment ? sharePaths : shareIds;
  if (!validId(memberId) || !Array.isArray(selectedMembers) || selectedMembers.length === 0 ||
      selectedMembers.length > 200 || !selectedMembers.every(validId) || !selectedMembers.includes(memberId) ||
      !Array.isArray(selections) || selections.length === 0 || selections.length > 200 ||
      new Set(selections).size !== selections.length ||
      !selections.every((id) => isGroupPayment
        ? typeof id === "string" && /^matches\/[^/]+\/shares\/[^/]+$/.test(id)
        : validId(id))) {
    return res.status(400).json({ error: "Select valid members and unique pending shares." });
  }

  try {
    const db = admin.firestore();
    let selectedShareDocs;
    if (isGroupPayment) {
      selectedShareDocs = await db.getAll(...sharePaths.map((path) => db.doc(path)));
    } else {
      const querySnapshot = await db.collectionGroup("shares")
        .where("memberId", "==", memberId).where("status", "==", "PENDING").get();
      selectedShareDocs = querySnapshot.docs.filter((doc) => shareIds.includes(doc.id) && groupIdOf(doc.data()) === groupId);
    }
    if (selectedShareDocs.length !== selections.length || selectedShareDocs.some((doc) => !doc.exists)) {
      return res.status(409).json({ error: "Some debts have changed. Reload and select them again." });
    }
    const matchPaths = [...new Set(selectedShareDocs.map((doc) => doc.ref.path.split("/").slice(0, 2).join("/")))];
    const matches = await db.getAll(...matchPaths.map((path) => db.doc(path)));
    if (selectedShareDocs.some((doc) => groupIdOf(doc.data()) !== groupId) ||
        matches.some((doc) => doc.exists && groupIdOf(doc.data()) !== groupId)) {
      return res.status(409).json({ error: "MIXED_GROUP" });
    }
    if (selectedShareDocs.some((doc) => {
      const data = doc.data();
      return !selectedMembers.includes(data.memberId) || data.status !== "PENDING" ||
        !Number.isSafeInteger(data.amount) || data.amount <= 0;
    })) {
      return res.status(409).json({ error: "Selected debts must be pending, positive, and belong to the selected members." });
    }
    if (isGroupPayment) {
      if (matches.some((doc) => !doc.exists || doc.data().isDeleted || doc.data().status !== "PUBLISHED")) {
        return res.status(409).json({ error: "Only published, active matches can be paid." });
      }
    }
    const totalAmount = selectedShareDocs.reduce((sum, doc) => sum + doc.data().amount, 0);
    if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
      return res.status(400).json({ error: "Total amount must be a positive integer." });
    }
    const fetchedShareIds = selectedShareDocs.map((doc) => doc.id);
    const paidMemberIds = [...new Set(selectedShareDocs.map((doc) => doc.data().memberId))];

    const orderCode = Date.now();

    // Fetch member name
    const memberDoc = await db.collection("members").doc(memberId).get();
    const memberName = isGroupPayment && paidMemberIds.length > 1
      ? `Group ${paidMemberIds.length}`
      : memberDoc.exists ? memberDoc.data().name : "";

    // Remove Vietnamese diacritics for payment description
    const removeDiacritics = (str) => {
      return str
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D");
    };
    const cleanName = removeDiacritics(memberName)
      .replace(/[^a-zA-Z0-9\s]/g, "") // Remove special characters
      .replace(/\s+/g, " ")
      .trim();

    // Short code (last 6 digits of timestamp)
    const shortCode = String(orderCode).slice(-6);

    // PayOS description max 25 chars: "{fullNameTruncated} {shortCode}"
    // Truncate cleanName if needed (max 18 chars to leave room for space + 6-digit shortCode)
    const shortName = cleanName.slice(0, 18).trim();
    const description = shortName
      ? `${shortName} ${shortCode}`
      : `TienBanh ${shortCode}`;

    // Create a payment request document to store context
    const paymentRequestRef = db
      .collection("paymentRequests")
      .doc(String(orderCode));
    await paymentRequestRef.set({
      groupId,
      orderCode,
      shareIds: fetchedShareIds,
      sharePaths: selectedShareDocs.map((doc) => doc.ref.path),
      totalAmount,
      memberIds: paidMemberIds,
      memberId,
      paidByAccountUid,
      paidByMemberId,
      paidByName,
      ratings: ratings || null, // Store ratings, can be null
      status: "PENDING",
      createdAt: FieldValue.serverTimestamp(),
    });

    // Use a batch to update all selected shares with the same orderCode
    const batch = db.batch();
    selectedShareDocs.forEach((doc) => {
      batch.update(doc.ref, { payosOrderCode: orderCode });
    });
    await batch.commit();

    if (isMuted()) {
      console.log("[muted] payos", orderCode);
      return res.json({ checkoutUrl: "/public/payment-cancel?mock=1&orderCode=" + orderCode, orderCode });
    }

    const paymentData = {
      orderCode,
      amount: totalAmount,
      description,
      returnUrl: !req.body?.groupId && groupId === DEFAULT_GROUP_ID ? process.env.PAYOS_RETURN_URL : new URL(process.env.PAYOS_RETURN_URL).origin + "/g/" + groupId + "/public/payment-success",
      cancelUrl: !req.body?.groupId && groupId === DEFAULT_GROUP_ID ? process.env.PAYOS_CANCEL_URL : new URL(process.env.PAYOS_CANCEL_URL).origin + "/g/" + groupId + "/public/payment-cancel",
      // Removed bank: "ACB" - let PayOS auto-select based on merchant account
    };

    let paymentLink;
    try {
      paymentLink = await payos.paymentRequests.create(paymentData);
    } catch (payosError) {
      console.error("PayOS API Error:", {
        message: payosError.message,
        code: payosError.code,
        data: payosError.data,
        orderCode,
        amount: totalAmount,
      });

      // Return user-friendly error message
      return res.status(400).json({
        error: "Không thể tạo link thanh toán",
        details: payosError.message || "Lỗi từ cổng thanh toán PayOS",
        payosError: {
          message: payosError.message,
          code: payosError.code,
        },
      });
    }

    // Return the entire payment link object for the embedded checkout
    res.json({ ...paymentLink, orderCode, returnUrl: paymentData.returnUrl });
  } catch (error) {
    console.error("Error creating payment link:", error);
    res
      .status(500)
      .json({ error: "Failed to create payment link", details: error.message });
  }
});

const payosWebhookHandler = async (req, res) => {
  try {
    const webhookData = await payos.webhooks.verify(req.body);
    console.log("Webhook verified successfully:", webhookData);

    // More reliable: only check for the success code. The description text can change.
    if (webhookData.code === "00") {
      const orderCode = webhookData.orderCode;
      const db = admin.firestore();

      // Capture payment context for post-transaction notifications.
      let paidContext = null; // { memberName, totalPaid, affectedMatchIds: Set<string> }
      let sharedBillPaidNotices = []; // [{ groupId, bill, items, closed }]

      // Start a transaction to ensure atomicity
      await db.runTransaction(async (transaction) => {
        paidContext = null;
        sharedBillPaidNotices = [];
        // 1. Get the payment request to access ratings and shareIds
        const paymentRequestRef = db
          .collection("paymentRequests")
          .doc(String(orderCode));
        const paymentRequestSnap = await transaction.get(paymentRequestRef);

        if (!paymentRequestSnap.exists) {
          console.error(
            `Webhook: No payment request found for orderCode ${orderCode}`
          );
          // Don't throw, just log and exit, as PayOS might retry.
          return;
        }
        const paymentRequestData = paymentRequestSnap.data();
        if (paymentRequestData.status === "PAID") return;
        // Read the bank balance anchor before any write (Firestore transactions need reads first).
        const bankAnchorSnap = await transaction.get(settlementRef(db));
        // Money that really entered the platform bank for this order (PayOS amount, not the share sum).
        const bankInEntry = {
          type: "in",
          source: "payos",
          amount: Number(webhookData.amount) || Number(paymentRequestData.totalAmount) || 0,
          orderCode: String(orderCode),
          groupId: paymentRequestData.groupId || null,
          memberId: paymentRequestData.memberId || null,
          note: "PayOS webhook",
        };

        // Shared bills webhook processing
        if (paymentRequestData.kind === "shared_bills" || Array.isArray(paymentRequestData.billAllocations)) {
          const allocItems = paymentRequestData.billAllocations || [];
          const timestamp = FieldValue.serverTimestamp();
          const noticeByBill = new Map();
          for (const item of allocItems) {
            const allocRef = db.doc(`groups/${paymentRequestData.groupId}/bills/${item.billId}/allocations/${item.allocationId}`);
            const allocSnap = await transaction.get(allocRef);
            if (allocSnap.exists && allocSnap.data().state !== "paid") {
              const allocData = allocSnap.data();
              const allocMemberId = allocData.memberId || paymentRequestData.memberId;
              transaction.update(allocRef, {
                state: "paid",
                paidAt: timestamp,
                channel: "PAYOS",
                payosOrderCode: orderCode,
                ...(paymentRequestData.paidByAccountUid ? { paidByAccountUid: paymentRequestData.paidByAccountUid } : {}),
                ...(paymentRequestData.paidByMemberId ? { paidByMemberId: paymentRequestData.paidByMemberId } : {}),
                ...(paymentRequestData.paidByName ? { paidByName: paymentRequestData.paidByName } : {}),
              });
              const billRef = db.doc(`groups/${paymentRequestData.groupId}/bills/${item.billId}`);
              const [billSnap, allAllocSnap] = await Promise.all([
                transaction.get(billRef),
                transaction.get(billRef.collection("allocations")),
              ]);
              const stillUnpaid = allAllocSnap.docs.some((d) => d.id === item.allocationId ? false : d.data().state === "unpaid");
              transaction.update(billRef, { state: stillUnpaid ? "open" : "closed", updatedAt: timestamp });
              const eventRef = billRef.collection("paymentEvents").doc(`${orderCode}_${item.allocationId}`);
              transaction.set(eventRef, {
                type: "confirm",
                memberId: allocMemberId,
                actorUid: paymentRequestData.paidByAccountUid || "payos_webhook",
                ...(paymentRequestData.paidByAccountUid ? { paidByAccountUid: paymentRequestData.paidByAccountUid } : {}),
                ...(paymentRequestData.paidByMemberId ? { paidByMemberId: paymentRequestData.paidByMemberId } : {}),
                ...(paymentRequestData.paidByName ? { paidByName: paymentRequestData.paidByName } : {}),
                amountVnd: allocData.amountVnd,
                method: "payos",
                transferReference: String(orderCode),
                createdAt: timestamp,
              });
              if (!noticeByBill.has(item.billId)) {
                noticeByBill.set(item.billId, {
                  groupId: paymentRequestData.groupId,
                  bill: billSnap.exists ? billSnap.data() : { title: "Khoản thu" },
                  items: [],
                  closed: !stillUnpaid,
                });
              }
              const entry = noticeByBill.get(item.billId);
              entry.items.push({ name: allocData.name || allocMemberId, amountVnd: allocData.amountVnd });
              entry.closed = !stillUnpaid;
            }
          }
          sharedBillPaidNotices = Array.from(noticeByBill.values());
          applyBankDelta({ writer: transaction, db, FieldValue, anchorSnap: bankAnchorSnap, ledgerId: `payos_${orderCode}`, entry: bankInEntry });
          transaction.update(paymentRequestRef, {
            status: "PAID",
            paidAt: timestamp,
            webhook: webhookData,
          });
          return;
        }

        // Use the immutable selection: another checkout may replace payosOrderCode.
        let shareDocs;
        if (paymentRequestData.sharePaths?.length) {
          if (webhookData.amount !== paymentRequestData.totalAmount) {
            throw new Error(`Webhook amount mismatch for order ${orderCode}`);
          }
          shareDocs = await transaction.getAll(
            ...paymentRequestData.sharePaths.map((path) => db.doc(path))
          );
          if (shareDocs.some((doc) => !doc.exists) ||
              shareDocs.reduce((sum, doc) => sum + doc.data().amount, 0) !== paymentRequestData.totalAmount) {
            throw new Error(`Webhook: selected debts have changed for order ${orderCode}`);
          }
        } else {
          // Existing orders created before sharePaths were stored.
          const sharesSnapshot = await transaction.get(db.collectionGroup("shares")
            .where("payosOrderCode", "==", orderCode));
          shareDocs = sharesSnapshot.docs;
        }
        if (shareDocs.length === 0) {
          console.error(`Webhook: No shares found for orderCode ${orderCode}`);
          return;
        }
        const groupId = paymentRequestData.groupId || groupIdOf(shareDocs[0].data());
        const alreadyPaidShareCount = shareDocs.filter((doc) => doc.data().status === "PAID").length;
        const ownerIds = [...new Set(shareDocs.map((doc) => doc.data().memberId))];
        const ownerDocs = await transaction.getAll(...ownerIds.map((id) => db.collection("members").doc(id)));
        const ownerNames = new Map(ownerDocs.map((doc) => [doc.id, doc.exists ? doc.data().name : "A member"]));

        // 3. Process ratings if they exist
        if (
          paymentRequestData.ratings &&
          Array.isArray(paymentRequestData.ratings)
        ) {
          for (const rating of paymentRequestData.ratings) {
            const { matchId, ratedByMemberId, playerRatings, mvpPlayerId } =
              rating;
            if (matchId && ratedByMemberId && playerRatings && mvpPlayerId) {
              const ratingRef = db
                .collection("matches")
                .doc(matchId)
                .collection("ratings")
                .doc();
              transaction.set(ratingRef, {
                groupId,
                ratedByMemberId,
                playerRatings,
                mvpPlayerId,
                createdAt: FieldValue.serverTimestamp(),
                orderCode, // Link back to the payment
              });
            }
          }
        }

        // 4. Update share statuses and create notifications
        const memberName = ownerIds.map((id) => ownerNames.get(id)).join(", ");

        let totalPaid = 0;
        const affectedMatchIds = new Set();

        shareDocs.forEach((doc) => {
          const shareData = doc.data();
          if (shareData.status !== "PAID") {
            const nowIso = new Date().toISOString();
            const sharePaidByName = paymentRequestData.paidByName || "PayOS Gateway";
            transaction.update(doc.ref, {
              status: "PAID",
              paidAt: nowIso,
              channel: "PAYOS",
              paidMethod: "PAYOS",
              paidReason: "Thanh toán thành công qua PayOS",
              paidByName: sharePaidByName,
              ...(paymentRequestData.paidByAccountUid ? { paidByAccountUid: paymentRequestData.paidByAccountUid } : {}),
              ...(paymentRequestData.paidByMemberId ? { paidByMemberId: paymentRequestData.paidByMemberId } : {}),
              ...(typeof FieldValue?.arrayUnion === "function" ? {
                paymentHistory: FieldValue.arrayUnion({
                  status: "PAID",
                  method: "PAYOS",
                  reason: "Thanh toán thành công qua PayOS",
                  actorName: sharePaidByName,
                  timestamp: nowIso,
                }),
              } : {}),
              meta: { webhook: webhookData },
            });

            const notificationRef = db.collection("notifications").doc();
            const matchId = shareData.matchId || doc.ref.parent?.parent?.id;
            if (!matchId) {
              console.error(`CRITICAL: matchId is missing in share ${doc.id}`);
              return;
            }
            transaction.set(notificationRef, {
              groupId,
              message: `${ownerNames.get(shareData.memberId) || "Thành viên"} đã thanh toán ${(shareData.amount || 0).toLocaleString()} VND`,
              matchId: matchId,
              shareId: doc.id,
              isRead: false,
              createdAt: FieldValue.serverTimestamp(),
            });

            totalPaid += shareData.amount || 0;
            affectedMatchIds.add(matchId);
          }
        });

        // 5. Update the payment request status
        applyBankDelta({
          writer: transaction,
          db,
          FieldValue,
          anchorSnap: bankAnchorSnap,
          ledgerId: `payos_${orderCode}`,
          entry: {
            ...bankInEntry,
            memberName: memberName || null,
            note: memberName ? `PayOS: ${memberName}` : bankInEntry.note,
            sharesPaidAmount: totalPaid,
          },
        });
        transaction.update(paymentRequestRef, {
          alreadyPaidShareCount,
          status: "PAID",
          paidAt: FieldValue.serverTimestamp(),
        });

        paidContext = { groupId, memberName, totalPaid, affectedMatchIds };
      });

      console.log(
        `Successfully processed payment and ratings for orderCode: ${orderCode}`
      );

      // Post-transaction: notify shared bills or enqueue Slack notifications.
      for (const notice of sharedBillPaidNotices) {
        if (notice.items.length > 0) {
          await notifySharedBillEvent({
            db,
            groupId: notice.groupId,
            telegram: createTelegramClient({ token: process.env.TELEGRAM_BOT_TOKEN }),
            slack,
            muted: isMuted(),
            text: billPaidOnlineText(notice.bill, notice.items, notice.closed),
          }).catch((e) => console.error("[billNotifications] webhook notify failed", e));
        }
      }
      if (paidContext && paidContext.totalPaid > 0) {
        await db
          .collection("paymentQueue")
          .add({
            groupId: paidContext.groupId,
            memberName: paidContext.memberName,
            totalPaid: paidContext.totalPaid,
            affectedMatchIds: Array.from(paidContext.affectedMatchIds),
            enqueuedAt: FieldValue.serverTimestamp(),
          })
          .catch((e) => console.error("[slack] Queueing payment failed", e));
      }
    } else {
      console.log("Webhook received for non-successful payment:", webhookData);
    }
    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error processing webhook:", error);
    res
      .status(500)
      .json({ error: "Webhook processing failed", details: error.message });
  }
};

apiRoutes.get("/payos-webhook", (req, res) => {
  res.status(200).send("Webhook URL is active and ready to receive data.");
});
apiRoutes.post("/payos-webhook", payosWebhookHandler);
apiRoutes.put("/payos-webhook", payosWebhookHandler);

const verifyPaymentHandler = async (req, res) => {
  if (!verifyPaymentLimiter(req)) {
    return res.status(429).json({ error: "RATE_LIMITED", message: "Too many verification requests. Please try again later." });
  }
  try {
    const rawOrderCode = req.params?.orderCode || req.body?.orderCode || req.query?.orderCode;
    const orderCode = Number(rawOrderCode);
    if (!Number.isSafeInteger(orderCode) || orderCode <= 0) {
      return res.status(400).json({ error: "INVALID_ORDER_CODE", message: "Mã đơn hàng không hợp lệ" });
    }

    const db = admin.firestore();
    const paymentRequestRef = db.collection("paymentRequests").doc(String(orderCode));
    const paymentRequestSnap = await paymentRequestRef.get();

    if (!paymentRequestSnap.exists) {
      return res.status(404).json({ error: "PAYMENT_NOT_FOUND", message: "Không tìm thấy yêu cầu thanh toán" });
    }

    const paymentRequestData = paymentRequestSnap.data();
    if (paymentRequestData.status === "PAID") {
      return res.json({ success: true, status: "PAID", orderCode, alreadyPaid: true });
    }
    if (paymentRequestData.status === "CANCELLED") {
      return res.json({ success: true, status: "CANCELLED", orderCode });
    }

    // Proactively query PayOS for the latest transaction status
    const paymentInfo = await payos.paymentRequests.get(orderCode);
    if (paymentInfo && paymentInfo.status === "PAID") {
      let paidContext = null;
      let sharedBillPaidNotices = [];
      await db.runTransaction(async (transaction) => {
        paidContext = null;
        sharedBillPaidNotices = [];
        const currentReqSnap = await transaction.get(paymentRequestRef);
        if (!currentReqSnap.exists) return;
        const currentReqData = currentReqSnap.data();
        if (currentReqData.status === "PAID") return;
        // Read the bank balance anchor before any write (Firestore transactions need reads first).
        const bankAnchorSnap = await transaction.get(settlementRef(db));
        const bankInEntry = {
          type: "in",
          source: "payos",
          amount: Number(paymentInfo.amountPaid) || Number(paymentInfo.amount) || Number(currentReqData.totalAmount) || 0,
          orderCode: String(orderCode),
          groupId: currentReqData.groupId || null,
          memberId: currentReqData.memberId || null,
          note: "PayOS verify",
        };

        // Shared bills processing
        if (currentReqData.kind === "shared_bills" || Array.isArray(currentReqData.billAllocations)) {
          const allocItems = currentReqData.billAllocations || [];
          const timestamp = FieldValue.serverTimestamp();
          const noticeByBill = new Map();
          for (const item of allocItems) {
            const allocRef = db.doc(`groups/${currentReqData.groupId}/bills/${item.billId}/allocations/${item.allocationId}`);
            const allocSnap = await transaction.get(allocRef);
            if (allocSnap.exists && allocSnap.data().state !== "paid") {
              const allocData = allocSnap.data();
              const allocMemberId = allocData.memberId || currentReqData.memberId;
              transaction.update(allocRef, {
                state: "paid",
                paidAt: timestamp,
                channel: "PAYOS",
                payosOrderCode: orderCode,
                ...(currentReqData.paidByAccountUid ? { paidByAccountUid: currentReqData.paidByAccountUid } : {}),
                ...(currentReqData.paidByMemberId ? { paidByMemberId: currentReqData.paidByMemberId } : {}),
                ...(currentReqData.paidByName ? { paidByName: currentReqData.paidByName } : {}),
              });
              const billRef = db.doc(`groups/${currentReqData.groupId}/bills/${item.billId}`);
              const [billSnap, allAllocSnap] = await Promise.all([
                transaction.get(billRef),
                transaction.get(billRef.collection("allocations")),
              ]);
              const stillUnpaid = allAllocSnap.docs.some((d) => d.id === item.allocationId ? false : d.data().state === "unpaid");
              transaction.update(billRef, { state: stillUnpaid ? "open" : "closed", updatedAt: timestamp });
              const eventRef = billRef.collection("paymentEvents").doc(`${orderCode}_${item.allocationId}`);
              transaction.set(eventRef, {
                type: "confirm",
                memberId: allocMemberId,
                actorUid: currentReqData.paidByAccountUid || "payos_verify",
                ...(currentReqData.paidByAccountUid ? { paidByAccountUid: currentReqData.paidByAccountUid } : {}),
                ...(currentReqData.paidByMemberId ? { paidByMemberId: currentReqData.paidByMemberId } : {}),
                ...(currentReqData.paidByName ? { paidByName: currentReqData.paidByName } : {}),
                amountVnd: allocData.amountVnd,
                method: "payos",
                transferReference: String(orderCode),
                createdAt: timestamp,
              });
              if (!noticeByBill.has(item.billId)) {
                noticeByBill.set(item.billId, {
                  groupId: currentReqData.groupId,
                  bill: billSnap.exists ? billSnap.data() : { title: "Khoản thu" },
                  items: [],
                  closed: !stillUnpaid,
                });
              }
              const entry = noticeByBill.get(item.billId);
              entry.items.push({ name: allocData.name || allocMemberId, amountVnd: allocData.amountVnd });
              entry.closed = !stillUnpaid;
            }
          }
          sharedBillPaidNotices = Array.from(noticeByBill.values());
          applyBankDelta({ writer: transaction, db, FieldValue, anchorSnap: bankAnchorSnap, ledgerId: `payos_${orderCode}`, entry: bankInEntry });
          transaction.update(paymentRequestRef, {
            status: "PAID",
            paidAt: timestamp,
            meta: { source: "verify", paymentInfo },
          });
          return;
        }

        // Match payment processing
        let shareDocs;
        if (currentReqData.sharePaths?.length) {
          shareDocs = await transaction.getAll(
            ...currentReqData.sharePaths.map((path) => db.doc(path))
          );
        } else {
          const sharesSnapshot = await transaction.get(
            db.collectionGroup("shares").where("payosOrderCode", "==", orderCode)
          );
          shareDocs = sharesSnapshot.docs;
        }

        if (!shareDocs || shareDocs.length === 0) {
          console.error(`Verify: No shares found for orderCode ${orderCode}`);
          return;
        }

        const groupId = currentReqData.groupId || groupIdOf(shareDocs[0].data());
        const alreadyPaidShareCount = shareDocs.filter((doc) => doc.data().status === "PAID").length;
        const ownerIds = [...new Set(shareDocs.map((doc) => doc.data().memberId))];
        const ownerDocs = await transaction.getAll(...ownerIds.map((id) => db.collection("members").doc(id)));
        const ownerNames = new Map(ownerDocs.map((doc) => [doc.id, doc.exists ? doc.data().name : "A member"]));

        // Process ratings if they exist
        if (currentReqData.ratings && Array.isArray(currentReqData.ratings)) {
          for (const rating of currentReqData.ratings) {
            const { matchId, ratedByMemberId, playerRatings, mvpPlayerId } = rating;
            if (matchId && ratedByMemberId && playerRatings && mvpPlayerId) {
              const ratingRef = db.collection("matches").doc(matchId).collection("ratings").doc();
              transaction.set(ratingRef, {
                groupId,
                ratedByMemberId,
                playerRatings,
                mvpPlayerId,
                createdAt: FieldValue.serverTimestamp(),
                orderCode,
              });
            }
          }
        }

        let totalPaid = 0;
        const affectedMatchIds = new Set();

        shareDocs.forEach((doc) => {
          const shareData = doc.data();
          if (shareData.status !== "PAID") {
            const nowIso = new Date().toISOString();
            const verifyPaidByName = currentReqData.paidByName || "PayOS Gateway";
            transaction.update(doc.ref, {
              status: "PAID",
              paidAt: nowIso,
              channel: "PAYOS",
              paidMethod: "PAYOS",
              paidReason: "Xác thực thanh toán PayOS thành công",
              paidByName: verifyPaidByName,
              ...(currentReqData.paidByAccountUid ? { paidByAccountUid: currentReqData.paidByAccountUid } : {}),
              ...(currentReqData.paidByMemberId ? { paidByMemberId: currentReqData.paidByMemberId } : {}),
              ...(typeof FieldValue?.arrayUnion === "function" ? {
                paymentHistory: FieldValue.arrayUnion({
                  status: "PAID",
                  method: "PAYOS",
                  reason: "Xác thực thanh toán PayOS thành công",
                  actorName: verifyPaidByName,
                  timestamp: nowIso,
                }),
              } : {}),
              meta: { source: "verify", paymentInfo },
            });

            const notificationRef = db.collection("notifications").doc();
            const matchId = shareData.matchId || doc.ref.parent?.parent?.id;
            if (matchId) {
              transaction.set(notificationRef, {
                groupId,
                message: `${ownerNames.get(shareData.memberId) || "Thành viên"} đã thanh toán ${(shareData.amount || 0).toLocaleString()} VND`,
                matchId: matchId,
                shareId: doc.id,
                isRead: false,
                createdAt: FieldValue.serverTimestamp(),
              });
            }

            totalPaid += shareData.amount || 0;
            if (matchId) affectedMatchIds.add(matchId);
          }
        });

        const verifyMemberName = ownerIds.map((id) => ownerNames.get(id)).filter(Boolean).join(", ");
        applyBankDelta({
          writer: transaction,
          db,
          FieldValue,
          anchorSnap: bankAnchorSnap,
          ledgerId: `payos_${orderCode}`,
          entry: {
            ...bankInEntry,
            memberName: verifyMemberName || null,
            note: verifyMemberName ? `PayOS: ${verifyMemberName}` : bankInEntry.note,
            sharesPaidAmount: totalPaid,
          },
        });
        transaction.update(paymentRequestRef, {
          alreadyPaidShareCount,
          status: "PAID",
          paidAt: FieldValue.serverTimestamp(),
          meta: { source: "verify", paymentInfo },
        });

        paidContext = {
          groupId,
          memberName: ownerIds.map((id) => ownerNames.get(id)).join(", "),
          totalPaid,
          affectedMatchIds,
        };
      });

      for (const notice of sharedBillPaidNotices) {
        if (notice.items.length > 0) {
          await notifySharedBillEvent({
            db,
            groupId: notice.groupId,
            telegram: createTelegramClient({ token: process.env.TELEGRAM_BOT_TOKEN }),
            slack,
            muted: isMuted(),
            text: billPaidOnlineText(notice.bill, notice.items, notice.closed),
          }).catch((e) => console.error("[billNotifications] verify notify failed", e));
        }
      }
      if (paidContext && paidContext.totalPaid > 0) {
        await db
          .collection("paymentQueue")
          .add({
            groupId: paidContext.groupId,
            memberName: paidContext.memberName,
            totalPaid: paidContext.totalPaid,
            affectedMatchIds: Array.from(paidContext.affectedMatchIds),
            enqueuedAt: FieldValue.serverTimestamp(),
          })
          .catch((e) => console.error("[slack] Queueing payment failed", e));
      }

      return res.json({
        success: true,
        status: "PAID",
        orderCode,
        amount: paymentInfo.amount,
        amountPaid: paymentInfo.amountPaid,
      });
    }

    return res.json({
      success: true,
      status: paymentInfo?.status || "PENDING",
      orderCode,
    });
  } catch (error) {
    console.error("Error verifying payment:", error);
    res.status(500).json({ error: "PAYMENT_VERIFY_FAILED" });
  }
};

const cancelPaymentHandler = async (req, res) => {
  if (!req.uid) {
    return res.status(401).json({ error: "UNAUTHENTICATED" });
  }
  try {
    const rawOrderCode = req.params?.orderCode || req.body?.orderCode;
    const orderCode = Number(rawOrderCode);
    if (!Number.isSafeInteger(orderCode) || orderCode <= 0) {
      return res.status(400).json({ error: "INVALID_ORDER_CODE", message: "Mã đơn hàng không hợp lệ" });
    }

    const db = admin.firestore();
    const paymentRequestRef = db.collection("paymentRequests").doc(String(orderCode));
    const snap = await paymentRequestRef.get();
    if (!snap.exists) {
      return res.status(404).json({ error: "PAYMENT_NOT_FOUND", message: "Không tìm thấy yêu cầu thanh toán" });
    }
    const paymentData = snap.data() || {};
    const groupId = groupIdOf(paymentData);
    const isPayer = Boolean(paymentData.paidByAccountUid && paymentData.paidByAccountUid === req.uid);
    const isStaff = isPayer ? false : Boolean(await resolveGroupRole(db, req.uid, groupId));
    if (!isPayer && !isStaff) {
      return res.status(403).json({ error: "FORBIDDEN" });
    }
    if (paymentData.status === "PAID") {
      return res.status(409).json({ error: "ALREADY_PAID" });
    }
    if (paymentData.status === "CANCELLED") {
      return res.json({ success: true, status: "CANCELLED", orderCode, alreadyCancelled: true });
    }

    const rawReason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    const reason = (rawReason || "Canceled by user or manager").slice(0, 200);
    const cancelResult = await payos.paymentRequests.cancel(orderCode, reason);

    await paymentRequestRef.update({
      status: "CANCELLED",
      cancelledAt: FieldValue.serverTimestamp(),
      cancelledBy: req.uid,
      cancellationReason: reason,
    });

    res.json({ success: true, status: "CANCELLED", orderCode, result: cancelResult });
  } catch (error) {
    console.error("Error cancelling payment link:", error);
    res.status(500).json({ error: "PAYMENT_CANCEL_FAILED" });
  }
};

apiRoutes.get("/payment/verify/:orderCode", verifyPaymentHandler);
apiRoutes.post("/payment/verify/:orderCode", verifyPaymentHandler);
apiRoutes.post("/payment/cancel/:orderCode", triggerAuth.requireUser, cancelPaymentHandler);

apiRoutes.post("/send-match-notification", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId } = req.body;

  if (!matchId) {
    return res.status(400).json({ error: "matchId is required" });
  }

  try {
    const db = admin.firestore();
    const matchDoc = await db.collection("matches").doc(matchId).get();
    if (!matchDoc.exists) {
      return res.status(404).json({ error: "Match not found" });
    }

    const matchData = matchDoc.data();
    const groupId = groupIdOf(matchData);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });
    const rostersSnapshot = await db
      .collection("matches")
      .doc(matchId)
      .collection("rosters")
      .get();
    if (rostersSnapshot.empty) {
      return res.status(200).json({ message: "No rosters for this match." });
    }

    const memberIds = new Set();
    rostersSnapshot.forEach((rosterDoc) => {
      const rosterData = rosterDoc.data();
      if (rosterData.memberIds && Array.isArray(rosterData.memberIds)) {
        rosterData.memberIds.forEach((id) => memberIds.add(id));
      }
    });

    if (memberIds.size === 0) {
      return res.status(200).json({ message: "No members found in rosters." });
    }

    const uniqueMemberIds = Array.from(memberIds);
    const membersSnapshot = await db
      .collection("members")
      .where(FieldPath.documentId(), "in", uniqueMemberIds)
      .get();

    const tokens = [];
    const groupTokens = new Set(await collectGroupTokens(groupId));
    membersSnapshot.forEach((memberDoc) => {
      const memberData = memberDoc.data();
      if (groupIdOf(memberData) === groupId && memberData.fcmToken && groupTokens.has(memberData.fcmToken)) {
        tokens.push(memberData.fcmToken);
      }
    });

    if (tokens.length === 0) {
      return res
        .status(200)
        .json({ message: "No members have subscribed to notifications." });
    }

    const dateObj = matchData.date;
    const formattedDate = slack.formatMatchDateOnly(dateObj);

    const message = {
      notification: {
        title: "Có hóa đơn trận đấu mới!",
        body: `Bạn có một hóa đơn mới cho trận đấu ngày ${formattedDate}. Mở ứng dụng để thanh toán ngay.`,
      },
      tokens: tokens,
    };

    let response;
    if (isMuted()) {
      console.log(`[muted] push ${tokens.length} tokens`);
      response = { successCount: 0, failureCount: 0, responses: [] };
    } else {
      response = await admin.messaging().sendMulticast(message);
    }
    console.log("Successfully sent message:", response);
    res.status(200).json({
      success: true,
      message: `Notification sent to ${response.successCount} devices.`,
    });
  } catch (error) {
    console.error("Error sending notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

const dispatchMatchOpened = async ({ db, groupId, matchId, match, groupData = null, autoAttendedNames = [] }) => {
  const targets = createGroupTargets({ db, env: process.env });
  const resolvedGroup = groupData || await (async () => {
    const groupSnap = await db.collection("groups").doc(groupId).get();
    return groupSnap.exists ? groupSnap.data() : null;
  })();
  const sportEmoji = getGroupEmoji(resolvedGroup);
  const matchNoun = getMatchNoun(resolvedGroup?.sport);
  const dateLabel = match?.date ? slack.formatMatchDateOnly(match.date) : "trận mới";

  // Telegram 1-on-1 member notifications.
  await getMemberNotifier(db)
    .sendMatchOpened({ groupId, matchId, match, groupData: resolvedGroup })
    .catch((e) => console.error("[memberNotifier] match-opened failed", e));

  // Slack: A1 — open attendance (must NOT be gated by Web Push subscriber count).
  const autoAttendSection =
    autoAttendedNames.length > 0
      ? `\n\n✅ *Đã tự động điểm danh ${autoAttendedNames.length} người:*\n${autoAttendedNames
          .map((n) => `   👤 ${n}`)
          .join("\n")}`
      : match?.skipAutoAttendance
        ? "\n\n🚫 _Trận này tắt auto — mọi người tự điểm danh nhé!_"
        : "";

  const target = await targets.getSlackTarget(groupId);
  if (target) {
    slack
      .sendBlock({
        headerText: `${sportEmoji} Đã mở điểm danh ${matchNoun.single} mới`,
        bodyMarkdown: `<!here>\n📅 *${slack.formatMatchDate(match?.date)}*${
          match?.venueName ? `\n📍 ${match.venueName}` : ""
        }${autoAttendSection}`,
        fields: [
          ...(match?.totalAmount
            ? [
                {
                  title: "💰 Tổng tiền dự kiến",
                  value: `${slack.formatVnd(match.totalAmount)} VND`,
                },
              ]
            : []),
          ...(match?.attendanceCloseHours
            ? [
                {
                  title: "⏱️ Giờ đóng cổng",
                  value: `${match.attendanceCloseHours}h trước giờ bắt đầu`,
                },
              ]
            : []),
        ],
        cta: {
          label: "Điểm danh ngay",
          url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
          style: "primary",
        },
        fallbackText: `${sportEmoji} ${matchNoun.capitalized} mới ${dateLabel} đã mở điểm danh`,
      }, target)
      .catch((e) => console.error("[slack] A1 failed", e));
  }

  // Web Push notifications.
  const tokens = await collectGroupTokens(groupId);
  if (tokens.length === 0) {
    return { successCount: 0, failureCount: 0, invalidTokens: 0, message: "No subscribers" };
  }

  return sendPushToTokens(tokens, {
    notification: {
      title: `${sportEmoji} Đã mở điểm danh ${matchNoun.single}!`,
      body: `${matchNoun.capitalized} ngày ${dateLabel} đã mở điểm danh. Vào ứng dụng để xác nhận.`,
    },
    data: {
      matchId,
      type: "attendance_created",
    },
  });
};

apiRoutes.post("/notify/attendance-created", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId } = req.body;
  if (!matchId) {
    return res.status(400).json({ error: "matchId is required" });
  }

  try {
    const db = admin.firestore();
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) {
      return res.status(404).json({ error: "Match not found" });
    }
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    // --- Auto Attendance Logic ---
    // Skip when match.skipAutoAttendance === true.
    let autoAttendedNames = [];
    if (match.skipAutoAttendance) {
      console.log(`Skipping auto-attendance for match ${matchId} (admin opted out)`);
    } else {
      const autoMembersQuery = db
        .collection("members")
        .where("autoAttendance", "==", true);
      const autoMembersSnap = await autoMembersQuery.get();

      if (!autoMembersSnap.empty) {
        const batch = db.batch();
        const attendanceCollectionRef = db
          .collection("matches")
          .doc(matchId)
          .collection("attendance");

        autoMembersSnap.forEach((doc) => {
          const memberData = doc.data();
          if (memberData.inactive || groupIdOf(memberData) !== groupId) return;
          autoAttendedNames.push(memberData.name || "Không rõ");
          const attendanceRef = attendanceCollectionRef.doc(doc.id);
          batch.set(
            attendanceRef,
            {
              timestamp: FieldValue.serverTimestamp(),
              memberName: memberData.name,
              userAgent: "Auto Attendance (System)",
            },
            { merge: true }
          );
        });

        await batch.commit();
        console.log(
          `Auto-attended ${autoAttendedNames.length} members for match ${matchId}`
        );
      }
    }
    // -----------------------------

    const result = await dispatchMatchOpened({ db, groupId, matchId, match, autoAttendedNames });
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error("Error sending attendance-created notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/attendance-deleted", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId } = req.body;
  if (!matchId) {
    return res.status(400).json({ error: "matchId is required" });
  }
  const rawReason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const reason = rawReason.slice(0, 500);
  const escapeSlackMrkdwn = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchSnap = await db.collection("matches").doc(matchId).get();
    const match = matchSnap.exists ? matchSnap.data() : null;
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const matchDateObj = match?.date
      ? (typeof match.date?.toDate === "function" ? match.date.toDate() : new Date(match.date))
      : null;
    if (matchDateObj && matchDateObj.getTime() < Date.now()) {
      return res.status(200).json({ success: false, skipped: true, reason: "MATCH_DATE_PASSED" });
    }

    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const sportEmoji = getGroupEmoji(groupData);
    const matchNoun = getMatchNoun(groupData?.sport);

    const dateLabel = match?.date
      ? slack.formatMatchDateOnly(match.date)
      : `${matchNoun.single} điểm danh`;

    const pushBody = reason
      ? `Điểm danh ${matchNoun.single} ${dateLabel} đã bị hủy.\nLý do: ${reason}`
      : `Điểm danh ${matchNoun.single} ${dateLabel} đã bị hủy. Vui lòng chờ thông báo mới.`;

    // Telegram 1-on-1 member notifications (runs even when there are no Web Push tokens).
    await getMemberNotifier(db)
      .sendMatchCancelled({ groupId, matchId, match, groupData, reason })
      .catch((e) => console.error("[memberNotifier] match-cancelled failed", e));

    const tokens = await collectGroupTokens(groupId);
    const result =
      tokens.length > 0
        ? await sendPushToTokens(tokens, {
            notification: {
              title: `${matchNoun.capitalized} điểm danh đã hủy`,
              body: pushBody,
            },
            data: {
              matchId,
              type: "attendance_deleted",
              ...(reason ? { reason } : {}),
            },
          })
        : { successCount: 0, failureCount: 0, invalidTokens: 0 };

    // Slack: A2 — attendance deleted (send even when there are no push tokens)
    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        const safeReason = reason ? escapeSlackMrkdwn(reason) : "";
        const reasonSection = safeReason ? `\n📝 *Lý do:* ${safeReason}` : "";
        const fallbackReason = safeReason ? ` — Lý do: ${safeReason}` : "";
        slack
          .sendBlock({
            headerText: `❌ Đã hủy ${matchNoun.single} điểm danh`,
            bodyMarkdown: `📅 ${matchNoun.capitalized} *${slack.formatMatchDate(match?.date)}* đã bị hủy.${
              match?.venueName ? `\n📍 ${match.venueName}` : ""
            }${reasonSection}\n\n😢 Hẹn anh em ${matchNoun.single} sau nhé!`,
            fallbackText: `${matchNoun.capitalized} ${dateLabel} đã hủy điểm danh${fallbackReason}`,
          }, target)
          .catch((e) => console.error("[slack] A2 failed", e));
      }
    }

    res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error("Error sending attendance-deleted notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

const recordMemberAction = async ({ db, groupId, matchId, memberId, memberName: resolvedName, action, match }) => {
  const targets = createGroupTargets({ db, env: process.env });
  const matchDateLabel = slack.formatMatchDate(match?.date);

  // CANCEL_ATTEND is time-sensitive and high-severity — send immediately
  // with a red attachment so it stands out from normal attendance messages.
  if (action === "CANCEL_ATTEND") {
    const now = new Date();
    const timeLabel = now.toLocaleString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit",
      timeZone: cfg.TIMEZONE,
    });
    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        const safeName = escapeSlackMrkdwn(resolvedName);
        await slack
          .postToSlack({
            text: `‼️🔴 ${safeName} vừa HỦY điểm danh — trận ${matchDateLabel}`,
            attachments: [
              {
                color: "danger",
                blocks: [
                  {
                    type: "header",
                    text: {
                      type: "plain_text",
                      text: "‼️ HỦY ĐIỂM DANH",
                      emoji: true,
                    },
                  },
                  {
                    type: "section",
                    text: {
                      type: "mrkdwn",
                      text: `📅 Trận *${matchDateLabel}*\n\n🔴 *${safeName}* đã hủy lúc *${timeLabel}*\n\n_Liên hệ để xác nhận hoặc tìm người thay thế._`,
                    },
                  },
                ],
              },
            ],
          }, target)
          .catch((e) => console.error("[slack] immediate CANCEL_ATTEND failed", e));
      }
    }

    return { success: true, mode: "immediate" };
  }

  // All other actions enqueue for batch flush.
  await db.collection("slackQueue").add({
    groupId,
    type: action,
    matchId,
    memberId,
    memberName: resolvedName,
    matchDateLabel,
    enqueuedAt: FieldValue.serverTimestamp(),
  });

  return { success: true, mode: "queued" };
};

apiRoutes.post("/notify/member-action", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId, memberId, action } = req.body;
  if (!matchId || !memberId || !action) {
    return res
      .status(400)
      .json({ error: "matchId, memberId, action are required" });
  }
  const validActions = [
    "ATTEND",
    "NOT_ATTEND",
    "CANCEL_ATTEND",
    "CANCEL_NOT_ATTEND",
  ];
  if (!validActions.includes(action)) {
    return res.status(400).json({ error: "Invalid action" });
  }

  try {
    const db = admin.firestore();
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const memberSnap = await db.collection("members").doc(memberId).get();
    if (!memberSnap.exists) return res.status(404).json({ error: "Member not found" });
    if (groupIdOf(memberSnap.data()) !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });
    const resolvedName = memberSnap.data().name || "Một thành viên";

    res.status(200).json(await recordMemberAction({ db, groupId, matchId, memberId, memberName: resolvedName, action, match }));
  } catch (error) {
    console.error("Error in /notify/member-action:", error);
    res.status(500).json({ error: "Failed to record action" });
  }
});

apiRoutes.post("/notify/match-published", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId } = req.body;
  if (!matchId) {
    return res.status(400).json({ error: "matchId is required" });
  }
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) {
      return res.status(404).json({ error: "Match not found" });
    }
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    // Anti-duplicate notification check: do not resend if already notified previously
    if (match.matchPublishedNotified) {
      console.log(`[notify/match-published] Match ${matchId} was already notified, skipping duplicate notifications.`);
      return res.status(200).json({ success: true, skipped: true, reason: "ALREADY_PUBLISHED" });
    }

    const sharesSnap = await db
      .collection("matches")
      .doc(matchId)
      .collection("shares")
      .get();
    const totalShares = sharesSnap.size;
    const totalAmount = sharesSnap.docs.reduce(
      (sum, d) => sum + (d.data().amount || 0),
      0
    );

    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const sportEmoji = getGroupEmoji(groupData);
    const matchNoun = getMatchNoun(groupData?.sport);

    // Push to FCM subscribers
    const tokens = await collectGroupTokens(groupId);
    let pushResult = { successCount: 0, failureCount: 0 };
    if (tokens.length > 0) {
      pushResult = await sendPushToTokens(tokens, {
        notification: {
          title: `${sportEmoji} Bill ${matchNoun.single} đã công khai!`,
          body: `Bill ${matchNoun.single} ${slack.formatMatchDate(
            match.date
          )} đã công khai. Vào để thanh toán.`,
        },
        data: { matchId, type: "match_published" },
      });
    }

    // Resolve người ứng tiền sân (nếu có)
    let paidByName = null;
    if (match.paidByMemberId) {
      const memberSnap = await db
        .collection("members")
        .doc(match.paidByMemberId)
        .get();
      if (memberSnap.exists && groupIdOf(memberSnap.data()) === groupId) {
        paidByName = memberSnap.data().name || null;
      }
    }

    // Telegram 1-on-1 personal bill notice (anti-spam):
    // ONLY participating members in THIS match who still have PENDING shares > 0.
    // Non-participants, PAID shares, and 0 VND / exempt shares are skipped.
    const pendingByMember = new Map();
    sharesSnap.docs.forEach((d) => {
      const share = d.data() || {};
      if (groupIdOf(share) !== groupId) return;
      if (share.status !== "PENDING") return;
      const amount = Number(share.amount) || 0;
      if (amount <= 0 || !share.memberId) return;
      pendingByMember.set(
        share.memberId,
        (pendingByMember.get(share.memberId) || 0) + amount
      );
    });

    if (pendingByMember.size > 0) {
      const pendingMemberIds = Array.from(pendingByMember.keys());
      const memberNameMap = new Map();
      for (const chunk of chunkArray(pendingMemberIds, 30)) {
        const mSnap = await db
          .collection("members")
          .where(FieldPath.documentId(), "in", chunk)
          .get();
        mSnap.forEach((m) => {
          if (groupIdOf(m.data()) === groupId && m.data()?.name) {
            memberNameMap.set(m.id, m.data().name);
          }
        });
      }
      const memberNotifier = getMemberNotifier(db);
      for (const [memberId, memberAmount] of pendingByMember.entries()) {
        await memberNotifier
          .sendMemberMatchBill({
            groupId,
            memberId,
            memberName: memberNameMap.get(memberId) || "",
            match,
            amount: memberAmount,
            paidByName,
            groupData,
          })
          .catch((e) =>
            console.error(
              `[memberNotifier] match-published bill DM failed for ${memberId}`,
              e
            )
          );
      }
    }

    // Slack: A6 — publish bill
    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        slack
          .sendBlock({
            headerText: `${sportEmoji} Bill ${matchNoun.single} đã công khai`,
            bodyMarkdown: `<!here>\n📅 *${slack.formatMatchDate(match.date)}*${
              match.venueName ? `\n📍 ${match.venueName}` : ""
            }${paidByName ? `\n💸 Người ứng tiền sân: *${paidByName}*` : ""}\n\n💳 Anh em vào thanh toán nhé!`,
            fields: [
              {
                title: "💰 Tổng tiền",
                value: `${slack.formatVnd(totalAmount)} VND`,
              },
              {
                title: "👥 Số người chia",
                value: `${totalShares} người`,
              },
            ],
            cta: {
              label: "Vào thanh toán",
              url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/pay`,
              style: "primary",
            },
            fallbackText: `${sportEmoji} Bill ${matchNoun.single} ${slack.formatMatchDate(
              match.date
            )} đã công khai`,
          }, target)
          .catch((e) => console.error("[slack] A6 failed", e));
      }
    }

    await matchSnap.ref.update({
      matchPublishedNotified: true,
      matchPublishedAt: FieldValue.serverTimestamp(),
      wasPublished: true,
      publishedAt: FieldValue.serverTimestamp(),
    });

    res.status(200).json({ success: true, ...pushResult });
  } catch (error) {
    console.error("Error sending match-published notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/match-updated", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId, previous = {} } = req.body || {};
  if (!matchId) return res.status(400).json({ error: "matchId is required" });
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const oldDate = toMatchDate(previous.date);
    const newDate = toMatchDate(match.date);
    const nowMs = Date.now();
    if (newDate && newDate.getTime() < nowMs && (!oldDate || oldDate.getTime() < nowMs)) {
      return res.status(200).json({ success: false, skipped: true, reason: "MATCH_DATE_PASSED" });
    }

    const changeLines = [];
    const slackChangeLines = [];
    let shouldResetGateFlags = false;

    const oldMinute = oldDate ? Math.floor(oldDate.getTime() / 60000) : null;
    const newMinute = newDate ? Math.floor(newDate.getTime() / 60000) : null;
    if (previous.date !== undefined && oldMinute !== newMinute) {
      shouldResetGateFlags = true;
      const oldText = oldDate ? slack.formatMatchDate(oldDate) : "Không rõ";
      const newText = newDate ? slack.formatMatchDate(newDate) : "Không rõ";
      changeLines.push(`Ngày/giờ: ${oldText} → ${newText}`);
      slackChangeLines.push(`📅 *Ngày/giờ:* ~${escapeSlackMrkdwn(oldText)}~ → *${escapeSlackMrkdwn(newText)}*`);
    }

    const oldVenue = typeof previous.venueName === "string" ? previous.venueName.trim() : "";
    const newVenue = typeof match.venueName === "string" ? match.venueName.trim() : "";
    if (previous.venueName !== undefined && oldVenue !== newVenue) {
      const oldText = oldVenue || "Chưa đặt";
      const newText = newVenue || "Chưa đặt";
      changeLines.push(`Sân: ${oldText} → ${newText}`);
      slackChangeLines.push(`📍 *Sân:* ~${escapeSlackMrkdwn(oldText)}~ → *${escapeSlackMrkdwn(newText)}*`);
    }

    const oldClose = previous.attendanceCloseHours !== undefined && previous.attendanceCloseHours !== null
      ? Number(previous.attendanceCloseHours)
      : null;
    const newClose = match.attendanceCloseHours !== undefined && match.attendanceCloseHours !== null
      ? Number(match.attendanceCloseHours)
      : null;
    if (previous.attendanceCloseHours !== undefined && oldClose !== newClose) {
      shouldResetGateFlags = true;
      changeLines.push(`Giờ đóng cổng: ${oldClose ?? 12}h → ${newClose ?? 12}h trước giờ bắt đầu`);
      slackChangeLines.push(`🚪 *Giờ đóng cổng:* ${oldClose ?? 12}h → *${newClose ?? 12}h* trước giờ bắt đầu`);
    }

    if (
      previous.attendanceReminderOnly !== undefined &&
      Boolean(previous.attendanceReminderOnly) !== Boolean(match.attendanceReminderOnly)
    ) {
      const modeText = match.attendanceReminderOnly
        ? "Chỉ nhắc chốt sân (cổng vẫn mở)"
        : "Đóng cổng đúng giờ";
      changeLines.push(`Chế độ cổng điểm danh: ${modeText}`);
      slackChangeLines.push(`⚙️ *Chế độ cổng:* ${escapeSlackMrkdwn(modeText)}`);
    }

    if (changeLines.length === 0) {
      return res.status(200).json({ success: true, skipped: true, reason: "NO_CHANGES" });
    }

    if (shouldResetGateFlags) {
      await matchSnap.ref.update({
        attendanceWarnedNotified: false,
        attendanceClosedNotified: false,
        lastDailyReminderDate: null,
      }).catch((e) => console.error("[notify/match-updated] reset flags failed", e));
    }

    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const sportEmoji = getGroupEmoji(groupData);
    const matchNoun = getMatchNoun(groupData?.sport);

    await getMemberNotifier(db)
      .sendMatchUpdated({ groupId, matchId, match, changeLines, groupData })
      .catch((e) => console.error("[memberNotifier] match-updated failed", e));

    const target = await targets.getSlackTarget(groupId);
    if (target) {
      slack
        .sendBlock({
          headerText: `🔄 Thay đổi thông tin ${matchNoun.single}`,
          bodyMarkdown: `<!here>\n${slackChangeLines.join("\n")}\n\n⚠️ Anh em kiểm tra và cập nhật lại điểm danh nếu cần nhé!`,
          cta: {
            label: "Xem điểm danh",
            url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
            style: "primary",
          },
          fallbackText: `${sportEmoji} Đã cập nhật thông tin ${matchNoun.single}: ${changeLines.join("; ")}`,
        }, target)
        .catch((e) => console.error("[slack] match-updated failed", e));
    }

    const tokens = await collectGroupTokens(groupId);
    const pushResult = tokens.length > 0
      ? await sendPushToTokens(tokens, {
          notification: {
            title: `${sportEmoji} Thay đổi lịch ${matchNoun.single}!`,
            body: changeLines.join(" · "),
          },
          data: { matchId, type: "match_updated" },
        })
      : { successCount: 0, failureCount: 0, invalidTokens: 0 };

    res.status(200).json({ success: true, changes: changeLines, resetGateFlags: shouldResetGateFlags, ...pushResult });
  } catch (error) {
    console.error("Error sending match-updated notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/match-bill-updated", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId, changes = [] } = req.body || {};
  if (!matchId) return res.status(400).json({ error: "matchId is required" });
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });
    if (match.status !== "PUBLISHED") {
      return res.status(200).json({ success: true, skipped: true, reason: "MATCH_NOT_PUBLISHED" });
    }

    const validChanges = Array.isArray(changes)
      ? changes.filter((c) => c && typeof c.memberId === "string" && ["added", "changed", "removed"].includes(c.changeType))
      : [];
    if (validChanges.length === 0) {
      return res.status(200).json({ success: true, skipped: true, reason: "NO_CHANGES" });
    }

    const memberNameMap = new Map();
    const uniqueIds = [...new Set(validChanges.map((c) => c.memberId))];
    for (const chunk of chunkArray(uniqueIds, 30)) {
      const mSnap = await db.collection("members").where(FieldPath.documentId(), "in", chunk).get();
      mSnap.forEach((m) => {
        if (groupIdOf(m.data()) === groupId) memberNameMap.set(m.id, m.data().name || "Thành viên");
      });
    }

    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const matchNoun = getMatchNoun(groupData?.sport);
    const memberNotifier = getMemberNotifier(db);
    const slackLines = [];

    for (const c of validChanges) {
      const name = memberNameMap.get(c.memberId) || "Thành viên";
      const oldAmt = Number(c.oldAmount) || 0;
      const newAmt = Number(c.newAmount) || 0;
      if (c.changeType === "changed" && oldAmt === newAmt) continue;
      if (c.changeType === "removed") {
        slackLines.push(`• ❌ *${escapeSlackMrkdwn(name)}*: xóa khỏi bill (trước: ${slack.formatVnd(oldAmt)} VND)`);
      } else if (c.changeType === "added") {
        slackLines.push(`• ➕ *${escapeSlackMrkdwn(name)}*: +${slack.formatVnd(newAmt)} VND`);
      } else {
        slackLines.push(`• ✏️ *${escapeSlackMrkdwn(name)}*: ${slack.formatVnd(oldAmt)} → *${slack.formatVnd(newAmt)} VND*`);
      }
      await memberNotifier
        .sendMatchBillUpdated({
          groupId,
          memberId: c.memberId,
          memberName: name,
          match,
          changeType: c.changeType,
          oldAmount: oldAmt,
          newAmount: newAmt,
          groupData,
        })
        .catch((e) => console.error(`[memberNotifier] bill-updated failed for ${c.memberId}`, e));
    }

    if (slackLines.length === 0) {
      return res.status(200).json({ success: true, skipped: true, reason: "NO_CHANGES" });
    }

    const target = await targets.getSlackTarget(groupId);
    if (target) {
      slack
        .sendBlock({
          headerText: `📝 Cập nhật bill ${matchNoun.single}`,
          bodyMarkdown: `📅 *${slack.formatMatchDate(match.date)}*\n\n${slackLines.slice(0, 30).join("\n")}${
            slackLines.length > 30 ? `\n_...và ${slackLines.length - 30} thay đổi khác_` : ""
          }`,
          cta: {
            label: "Kiểm tra bill",
            url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/pay`,
            style: "primary",
          },
          fallbackText: `Đã cập nhật bill ${matchNoun.single} ${slack.formatMatchDateOnly(match.date)}`,
        }, target)
        .catch((e) => console.error("[slack] match-bill-updated failed", e));
    }

    const tokens = await collectGroupTokens(groupId);
    const pushResult = tokens.length > 0
      ? await sendPushToTokens(tokens, {
          notification: {
            title: `📝 Bill ${matchNoun.single} đã điều chỉnh`,
            body: `Có ${slackLines.length} khoản thay đổi cho ${matchNoun.single} ngày ${slack.formatMatchDateOnly(match.date)}.`,
          },
          data: { matchId, type: "match_bill_updated" },
        })
      : { successCount: 0, failureCount: 0, invalidTokens: 0 };

    res.status(200).json({ success: true, updatedCount: slackLines.length, ...pushResult });
  } catch (error) {
    console.error("Error sending match-bill-updated notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/attendance-admin-changed", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId, memberId, action } = req.body || {};
  if (!matchId || !memberId || !["added", "removed"].includes(action)) {
    return res.status(400).json({ error: "matchId, memberId, and action (added|removed) are required" });
  }
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const [matchSnap, memberSnap] = await Promise.all([
      db.collection("matches").doc(matchId).get(),
      db.collection("members").doc(memberId).get(),
    ]);
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    if (!memberSnap.exists) return res.status(404).json({ error: "Member not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });
    if (groupIdOf(memberSnap.data()) !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const matchDateObj = toMatchDate(match.date);
    if (matchDateObj && matchDateObj.getTime() < Date.now()) {
      return res.status(200).json({ success: false, skipped: true, reason: "MATCH_DATE_PASSED" });
    }

    const memberName = memberSnap.data().name || "Thành viên";
    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const matchNoun = getMatchNoun(groupData?.sport);

    await getMemberNotifier(db)
      .sendAttendanceAdminChanged({ groupId, memberId, memberName, match, action, groupData })
      .catch((e) => console.error("[memberNotifier] attendance-admin-changed failed", e));

    const target = await targets.getSlackTarget(groupId);
    if (target) {
      const isAdded = action === "added";
      slack
        .sendBlock({
          headerText: isAdded ? "✅ Admin đã thêm điểm danh" : "⚠️ Admin đã hủy điểm danh",
          bodyMarkdown: `📅 ${matchNoun.capitalized} *${slack.formatMatchDate(match.date)}*\n👤 *${escapeSlackMrkdwn(memberName)}* đã được quản trị viên ${isAdded ? "thêm vào" : "xóa khỏi"} danh sách tham gia.`,
          fallbackText: `Admin đã ${isAdded ? "thêm" : "hủy"} điểm danh của ${memberName}`,
        }, target)
        .catch((e) => console.error("[slack] attendance-admin-changed failed", e));
    }

    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error sending attendance-admin-changed notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/match-unpublished", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId } = req.body || {};
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!matchId) return res.status(400).json({ error: "matchId is required" });
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const matchNoun = getMatchNoun(groupData?.sport);

    await getMemberNotifier(db)
      .sendMatchUnpublished({ groupId, match, groupData, reason })
      .catch((e) => console.error("[memberNotifier] match-unpublished failed", e));

    const target = await targets.getSlackTarget(groupId);
    if (target) {
      slack
        .sendBlock({
          headerText: `🔒 Tạm ẩn bill ${matchNoun.single}`,
          bodyMarkdown: `<!here>\n📅 *${slack.formatMatchDate(match.date)}*${reason ? `\n📝 *Lý do:* ${escapeSlackMrkdwn(reason)}` : ""}\n\nBill tạm ẩn để quản trị viên điều chỉnh. Anh em chờ thông báo mới trước khi chuyển khoản nhé.`,
          fallbackText: `Tạm ẩn bill ${matchNoun.single} ${slack.formatMatchDateOnly(match.date)}`,
        }, target)
        .catch((e) => console.error("[slack] match-unpublished failed", e));
    }

    const tokens = await collectGroupTokens(groupId);
    const pushResult = tokens.length > 0
      ? await sendPushToTokens(tokens, {
          notification: {
            title: `🔒 Tạm ẩn bill ${matchNoun.single}`,
            body: `Bill ${matchNoun.single} ${slack.formatMatchDateOnly(match.date)} đang được điều chỉnh. Vui lòng chờ thông báo mới.`,
          },
          data: { matchId, type: "match_unpublished" },
        })
      : { successCount: 0, failureCount: 0, invalidTokens: 0 };

    res.status(200).json({ success: true, ...pushResult });
  } catch (error) {
    console.error("Error sending match-unpublished notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/share-updated", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { matchId, memberId, status, amount = 0 } = req.body || {};
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  if (!matchId || !memberId || !["PAID", "PENDING"].includes(status)) {
    return res.status(400).json({ error: "matchId, memberId, and status (PAID|PENDING) are required" });
  }
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const [matchSnap, memberSnap] = await Promise.all([
      db.collection("matches").doc(matchId).get(),
      db.collection("members").doc(memberId).get(),
    ]);
    if (!matchSnap.exists) return res.status(404).json({ error: "Match not found" });
    if (!memberSnap.exists) return res.status(404).json({ error: "Member not found" });
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (req.body.groupId && req.body.groupId !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });
    if (groupIdOf(memberSnap.data()) !== groupId) return res.status(409).json({ error: "MIXED_GROUP" });

    const memberName = memberSnap.data().name || "Thành viên";
    const groupSnap = await db.collection("groups").doc(groupId).get();
    const groupData = groupSnap.exists ? groupSnap.data() : null;
    const numericAmount = Number(amount) || 0;

    await getMemberNotifier(db)
      .sendShareStatusChanged({
        groupId,
        memberId,
        memberName,
        match,
        status,
        amount: numericAmount,
        reason,
        groupData,
      })
      .catch((e) => console.error("[memberNotifier] share-updated failed", e));

    if (status === "PAID" && numericAmount > 0) {
      await db
        .collection("paymentQueue")
        .add({
          groupId,
          memberId,
          memberName,
          totalPaid: numericAmount,
          affectedMatchIds: [matchId],
          enqueuedAt: FieldValue.serverTimestamp(),
        })
        .catch((e) => console.error("[slack] Queueing manual payment failed", e));
    } else if (status === "PENDING") {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        slack
          .sendBlock({
            headerText: "⚠️ Hoàn tác xác nhận thanh toán",
            bodyMarkdown: `📅 Trận *${slack.formatMatchDate(match.date)}*\n👤 *${escapeSlackMrkdwn(memberName)}*: *${slack.formatVnd(numericAmount)} VND* → *CHƯA TRẢ*${
              reason ? `\n📝 *Lý do:* ${escapeSlackMrkdwn(reason)}` : ""
            }`,
            fallbackText: `Hoàn tác thanh toán của ${memberName} (${slack.formatVnd(numericAmount)} VND)`,
          }, target)
          .catch((e) => console.error("[slack] share-reverted failed", e));
      }
    }

    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error sending share-updated notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

apiRoutes.post("/notify/manual", triggerAuth.requireUser, requireTriggerStaff, async (req, res) => {
  const { title, body, sendSlack = false, sendTelegram = false } = req.body || {};
  const groupId = req.body.groupId || DEFAULT_GROUP_ID;
  if (!title || !body) {
    return res.status(400).json({ error: "title and body are required" });
  }
  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const tokens = await collectGroupTokens(groupId);
    const pushResult = tokens.length > 0
      ? await sendPushToTokens(tokens, {
          notification: {
            title,
            body,
          },
          data: { type: "manual_broadcast" },
        })
      : { successCount: 0, failureCount: 0, invalidTokens: 0 };

    if (sendSlack) {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        await slack
          .sendBlock({
            headerText: `📢 ${String(title).trim()}`,
            bodyMarkdown: `<!here>\n${escapeSlackMrkdwn(String(body).trim())}`,
            fallbackText: `${String(title).trim()}: ${String(body).trim()}`,
          }, target)
          .catch((e) => console.error("[slack] manual broadcast failed", e));
      }
    }

    if (sendTelegram) {
      await getMemberNotifier(db)
        .sendManualBroadcast({ groupId, title, body })
        .catch((e) => console.error("[memberNotifier] manual broadcast failed", e));
    }

    res.status(200).json({ success: true, ...pushResult });
  } catch (error) {
    console.error("Error sending manual notification:", error);
    res.status(500).json({ error: "Failed to send notification" });
  }
});

// =====================================================
// TEAM LOCK FLOW (Slack → Web → Lock teamsConfig)
// =====================================================

const generateToken = () => randomBytes(16).toString("hex");

apiRoutes.post("/teams/propose", async (req, res) => {
  if (!teamProposeLimiter(req)) {
    return res.status(429).json({ error: "RATE_LIMITED", message: "Too many attempts. Please try again later." });
  }
  const { matchId, teamsConfig } = req.body || {};
  if (
    typeof matchId !== "string" ||
    !matchId ||
    matchId.includes("/") ||
    !Array.isArray(teamsConfig) ||
    teamsConfig.length === 0
  ) {
    return res
      .status(400)
      .json({ error: "matchId and teamsConfig (non-empty array) are required" });
  }

  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });

    // Validate passcode against appConfig/publicPasscode.
    const { passcode } = req.body;
    const configSnap = await db.collection("appConfig").doc("publicPasscode").get();
    const storedPasscode = configSnap.exists ? configSnap.data()?.passcode : null;
    if (!storedPasscode) {
      return res.status(403).json({ error: "Chưa cấu hình passcode. Liên hệ admin." });
    }
    if (!timingSafeEqualStr(passcode, storedPasscode)) {
      return res.status(403).json({ error: "Passcode không đúng." });
    }

    const matchRef = db.collection("matches").doc(matchId);
    const matchSnap = await matchRef.get();
    if (!matchSnap.exists) {
      return res.status(404).json({ error: "Match not found" });
    }
    const match = matchSnap.data();
    const groupId = groupIdOf(match);
    if (groupId !== DEFAULT_GROUP_ID) return res.status(404).json({ error: "NOT_FOUND" });
    if (match.isChallenge) {
      return res.status(409).json({ error: "Trận đá kèo không dùng đề xuất đội hình." });
    }

    // Token expires at match time — after kickoff the lineup is locked anyway.
    let expiresAt = null;
    if (match.date?.toDate) {
      expiresAt = match.date.toDate();
    }

    const token = generateToken();
    const memberInfoById = await loadTeamMemberInfoMap(db, teamsConfig);

    // Sanitize teamsConfig — only keep fields we care about, nest nulls instead of undefined.
    const cleanTeams = teamsConfig.map((t) => ({
      id: String(t.id || ""),
      name: String(t.name || ""),
      members: Array.isArray(t.members)
        ? t.members.map((m) => {
            const id = String(m.id || "");
            const info = memberInfoById.get(id);
            return {
              id,
              name: String(m.name || info?.name || ""),
              elo: resolvePlayerElo(info?.elo, m.elo),
            };
          })
        : [],
    }));

    await matchRef.update({
      proposedTeam: {
        token,
        teamsConfig: cleanTeams,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt: expiresAt
          ? Timestamp.fromDate(expiresAt)
          : null,
      },
    });

    // Build Slack message with team breakdown and ELO ratings (per-player avatars when under block limit).
    const teamBlocks = formatTeamsLineupSlackBlocks(
      cleanTeams,
      memberInfoById,
      slack.buildMemberContextBlock
    );
    const teamDisplay = teamBlocks ? "" : formatTeamsLineupSlack(cleanTeams, memberInfoById);

    const lockUrl = `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/team-locked?token=${token}&matchId=${matchId}`;

    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        slack
          .sendBlock({
            headerText: "🏃 Đội hình đề xuất",
            bodyMarkdown: `<!here>\n📅 Trận *${slack.formatMatchDate(match.date)}*${
              match.venueName ? `\n📍 ${match.venueName}` : ""
            }${teamDisplay ? `\n\n${teamDisplay}` : ""}`,
            ...(teamBlocks && teamBlocks.length > 0 ? { extraBlocks: teamBlocks } : {}),
            footerMarkdown: "👇 Bấm nút bên dưới để chốt đội hình:",
            cta: {
              label: "Chốt đội hình",
              url: lockUrl,
              style: "primary",
            },
            fallbackText: "Đội hình đề xuất",
          }, target)
          .catch((e) => console.error("[slack] team-propose failed", e));
      }
    }

    res.status(200).json({ success: true, token });
  } catch (error) {
    console.error("Error in /teams/propose:", error);
    res.status(500).json({ error: "Failed to propose teams" });
  }
});

apiRoutes.post("/teams/lock", async (req, res) => {
  const { matchId, token } = req.body || {};
  if (
    typeof matchId !== "string" ||
    !matchId ||
    matchId.includes("/") ||
    typeof token !== "string" ||
    !token
  ) {
    return res.status(400).json({ error: "matchId and token are required" });
  }

  try {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const matchRef = db.collection("matches").doc(matchId);

    const result = await db.runTransaction(async (txn) => {
      const matchSnap = await txn.get(matchRef);
      if (!matchSnap.exists) {
        return { ok: false, reason: "Match not found", code: 404 };
      }
      const match = matchSnap.data();
      if (groupIdOf(match) !== DEFAULT_GROUP_ID) return { ok: false, reason: "NOT_FOUND", code: 404 };
      // An older proposal link must not overwrite the opponent of a match-mode game.
      if (match.isChallenge) return { ok: false, reason: "Trận đá kèo không dùng đề xuất đội hình.", code: 409 };
      const proposed = match.proposedTeam;

      if (!proposed) {
        // Could be already locked.
        if (match.lockedTeam) {
          return {
            ok: false,
            reason: "Đội hình đã được chốt trước đó",
            code: 409,
            already: match.lockedTeam,
          };
        }
        return { ok: false, reason: "Không có đề xuất đội hình", code: 404 };
      }

      if (!timingSafeEqualStr(proposed.token, token)) {
        // Token mismatch — likely a stale link from an older proposal.
        return {
          ok: false,
          reason:
            "Link đã bị thay thế bởi đề xuất mới. Vui lòng dùng link Slack mới nhất.",
          code: 410,
        };
      }

      // Expiry check.
      const now = new Date();
      const expiresAt = proposed.expiresAt?.toDate?.();
      if (expiresAt && now > expiresAt) {
        return {
          ok: false,
          reason: "Token đã hết hạn",
          code: 410,
        };
      }

      // Build new teamsConfig that preserves existing per-team percent + per-member overrides
      // when matchable; otherwise default to even split.
      const existingTeams = Array.isArray(match.teamsConfig)
        ? match.teamsConfig
        : [];
      const existingByTeamId = new Map(
        existingTeams.map((t) => [t.id, t])
      );

      const proposedTeams = proposed.teamsConfig || [];
      const teamCount = proposedTeams.length || 2;
      const evenPercent = Math.floor(100 / teamCount);

      const merged = proposedTeams.map((pt, idx) => {
        const ex = existingByTeamId.get(pt.id);
        const exMembersById = new Map(
          (ex?.members || []).map((m) => [m.id, m])
        );
        return {
          id: pt.id,
          name: pt.name || ex?.name || `Đội ${idx + 1}`,
          percent:
            typeof ex?.percent === "number" ? ex.percent : evenPercent,
          members: pt.members.map((pm) => {
            const exM = exMembersById.get(pm.id);
            return {
              id: pm.id,
              percent: exM?.percent ?? null,
              reason: exM?.reason ?? null,
            };
          }),
        };
      });

      const lockedTeam = {
        teamsConfig: merged,
        lockedAt: Timestamp.now(),
        userAgent: req.get("user-agent") || "Unknown",
        ip:
          req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
          req.ip ||
          "Unknown",
      };

      txn.update(matchRef, {
        teamsConfig: merged,
        lockedTeam,
        proposedTeam: FieldValue.delete(),
      });

      return { ok: true, lockedTeam, matchData: match, proposedTeams };
    });

    if (!result.ok) {
      return res
        .status(result.code || 400)
        .json({ error: result.reason, already: result.already });
    }

    // Post-transaction: bắn Slack confirmation.
    const matchSnapAfter = await matchRef.get();
    const matchAfter = matchSnapAfter.data();
    const groupId = groupIdOf(matchAfter);

    const memberInfoById = await loadTeamMemberInfoMap(db, [
      ...(result.proposedTeams || []),
      ...(matchAfter.teamsConfig || []),
    ]);

    const teamBlocks = formatTeamsLineupSlackBlocks(
      matchAfter.teamsConfig || [],
      memberInfoById,
      slack.buildMemberContextBlock
    );
    const teamBreakdown = teamBlocks
      ? ""
      : formatTeamsLineupSlack(matchAfter.teamsConfig || [], memberInfoById);

    const teamSummary = (matchAfter.teamsConfig || [])
      .filter((t) => (t.members || []).length > 0)
      .map((t) => `*${t.name}* (${(t.members || []).length})`)
      .join(" · ");
    const teamDisplay = teamBlocks
      ? ""
      : teamBreakdown || (teamSummary ? `🏁 ${teamSummary}` : "");

    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        slack
          .sendBlock({
            headerText: "✅ Đội hình đã được chốt",
            bodyMarkdown: `📅 Trận *${slack.formatMatchDate(matchAfter.date)}*${
              matchAfter.venueName ? `\n📍 ${matchAfter.venueName}` : ""
            }${teamDisplay ? `\n\n${teamDisplay}` : ""}`,
            ...(teamBlocks && teamBlocks.length > 0 ? { extraBlocks: teamBlocks } : {}),
            footerMarkdown: `🕐 _Chốt lúc ${slack.formatTimestamp(
              result.lockedTeam.lockedAt
            )}_`,
            fallbackText: "Đội hình đã được chốt",
          }, target)
          .catch((e) => console.error("[slack] team-locked failed", e));
      }
    }

    res.status(200).json({ success: true, lockedTeam: result.lockedTeam });
  } catch (error) {
    console.error("Error in /teams/lock:", error);
    res.status(500).json({ error: "Failed to lock teams" });
  }
});

// Dummy Slack interactions endpoint to prevent warnings on interactive buttons
apiRoutes.post("/slack/interactions", (req, res) => {
  return res.status(200).send("");
});

apiRoutes.use("/public", createPublicRouter({ db: admin.firestore(), auth: admin.auth(), FieldValue, Timestamp,
  onMemberAction: (params) => recordMemberAction({ db: admin.firestore(), ...params }),
}));
apiRoutes.use(createAccountRouter({ db: admin.firestore(), auth: admin.auth(), FieldValue }));
apiRoutes.use("/groups", createBillRouter({
  db: admin.firestore(),
  auth: admin.auth(),
  FieldValue,
  telegram: createTelegramClient({ token: process.env.TELEGRAM_BOT_TOKEN }),
  slack,
  isMuted,
}));
apiRoutes.use(createTelegramRouter({ db: admin.firestore(), auth: admin.auth(), FieldValue }));
apiRoutes.use(createMemberNotifyRouter({ db: admin.firestore(), auth: admin.auth(), FieldValue }));
apiRoutes.use("/groups", createGroupRouter({
  db: admin.firestore(),
  auth: admin.auth(),
  FieldValue,
  slack,
  onMatchOpened: ({ groupId, matchId, match, groupData }) =>
    dispatchMatchOpened({ db: admin.firestore(), groupId, matchId, match, groupData }),
}));
// Run verifyPaymentHandler in-process and capture its response (used by PayOS reconcile "record").
const recordPayosPayment = (orderCode) => new Promise((resolve) => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ status: this.statusCode, body }); return this; },
  };
  verifyPaymentHandler({ params: { orderCode: String(orderCode) }, body: {}, query: {} }, res);
});
apiRoutes.use("/platform/payos", createPayosReconcileRouter({ db: admin.firestore(), auth: admin.auth(),
  getPayosPaymentRequest: (orderCode) => payos.paymentRequests.get(orderCode), recordPayment: recordPayosPayment }));
apiRoutes.use("/platform", createPlatformRouter({ db: admin.firestore(), auth: admin.auth(), FieldValue }));

// Mount the API router under the /api prefix
app.use("/api", apiRoutes);

// --- Start Server ---
// app.listen(port, () => {
//   console.log(`Server is listening on port ${port}`);
// });

// Export the Express API as a Cloud Function
exports.api = onRequest({ invoker: "public" }, app);

exports.generateMonthlyBills = onSchedule(
  { schedule: "0 * * * *", timeZone: "Asia/Ho_Chi_Minh" },
  async () => {
    const results = await runScheduledBills({ db: admin.firestore(), FieldValue });
    console.log("Monthly bills", { processed: results.length, failed: results.filter((item) => !item.ok).length });
  },
);

exports.sendBillReminders = onSchedule(
  { schedule: "* * * * *", timeZone: "Asia/Ho_Chi_Minh" },
  async () => {
    const result = await deliverBillNotifications({ db: admin.firestore(), FieldValue,
      telegram: createTelegramClient(), slack, muted: isMuted() });
    console.log("Bill reminders", result);
  },
);

// =====================================================
// SCHEDULED CRON JOBS
// =====================================================

const TZ = cfg.TIMEZONE;

// Offset of TZ at `date` in milliseconds (e.g. ICT → +25200000).
// Robust across DST zones — VN has no DST, but keep generic so swapping
// TIMEZONE later doesn't introduce subtle bugs.
const getTzOffsetMs = (date, tz) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  let h = get("hour");
  if (h === 24) h = 0;
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    h,
    get("minute"),
    get("second")
  );
  return asUtc - date.getTime();
};

// Midnight of `date`'s day as observed in TZ, returned as a real UTC instant.
const startOfDayInTz = (date, tz) => {
  const offset = getTzOffsetMs(date, tz);
  const shifted = new Date(date.getTime() + offset);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - offset);
};

const computeClosingTime = (matchDate, closeHours) => {
  if (!matchDate) return null;
  const d =
    typeof matchDate.toDate === "function" ? matchDate.toDate() : new Date(matchDate);
  if (isNaN(d.getTime())) return null;
  const hours =
    typeof closeHours === "number"
      ? closeHours
      : cfg.DEFAULT_ATTENDANCE_CLOSE_HOURS;
  return new Date(d.getTime() - hours * 60 * 60 * 1000);
};

/**
 * A3 + A4 — fires "sắp đóng" (cảnh báo trước close) and "đã đóng" (past closingTime).
 * Each fires at most once per match (idempotent flags on match doc).
 */
exports.checkAttendanceClose = onSchedule(
  {
    schedule: `every ${cfg.ATTENDANCE_CHECK_MINUTES} minutes`,
    timeZone: TZ,
  },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const now = new Date();
    const warnWindowMs =
      cfg.ATTENDANCE_WARN_HOURS_BEFORE_CLOSE * 60 * 60 * 1000;

    const pendingSnap = await db
      .collection("matches")
      .where("status", "==", "PENDING")
      .get();

    const groupMap = new Map();
    for (const docSnap of pendingSnap.docs) {
      const data = docSnap.data();
      const groupId = groupIdOf(data);
      if (data.isDeleted) continue;
      const closing = computeClosingTime(data.date, data.attendanceCloseHours);
      if (!closing) continue;

      let groupData = groupMap.get(groupId);
      if (!groupData) {
        const gSnap = await db.collection("groups").doc(groupId).get();
        groupData = gSnap.exists ? gSnap.data() : {};
        groupMap.set(groupId, groupData);
      }
      const sportEmoji = getGroupEmoji(groupData);
      const matchNoun = getMatchNoun(groupData?.sport);

      const matchId = docSnap.id;

      // A3 — sắp đóng (within 4h window before closingTime)
      if (
        !data.attendanceWarnedNotified &&
        now < closing &&
        closing - now <= warnWindowMs
      ) {
        // Count attendance
        const attSnap = await db
          .collection("matches")
          .doc(matchId)
          .collection("attendance")
          .get();
        const attCount = attSnap.size;

        // Format remaining time as "Xh Ym" or "Xm".
        const remainingMs = closing - now;
        const remainingMin = Math.round(remainingMs / 60000);
        const remainingLabel =
          remainingMin >= 60
            ? `${Math.floor(remainingMin / 60)}h${
                remainingMin % 60 > 0 ? ` ${remainingMin % 60}m` : ""
              }`
            : `${remainingMin} phút`;

        const isReminderOnly = Boolean(data.attendanceReminderOnly);
        const notAttSnapA3 = await db
          .collection("matches")
          .doc(matchId)
          .collection("not_attending")
          .get();
        const excludedA3 = new Set([
          ...attSnap.docs.map((d) => d.id),
          ...notAttSnapA3.docs.map((d) => d.id),
        ]);
        const closingLabel = slack.formatTimestamp(closing);
        await getMemberNotifier(db)
          .sendMatchClosingSoon({
            groupId,
            match: data,
            groupData,
            excludedMemberIds: excludedA3,
            remainingLabel,
            closingLabel,
            attendingCount: attCount,
            isReminderOnly,
          })
          .catch((e) => console.error("[memberNotifier] A3 failed", e));

        const a3Tokens = await collectGroupTokens(groupId);
        if (a3Tokens.length > 0) {
          await sendPushToTokens(a3Tokens, {
            notification: {
              title: isReminderOnly ? "⏰ Sắp đến mốc chốt sân" : "⏰ Sắp đóng cổng điểm danh",
              body: `${matchNoun.capitalized} ${slack.formatMatchDateOnly(data.date)} — còn ${remainingLabel} (${attCount} người đã điểm danh).`,
            },
            data: { matchId, type: "attendance_closing_soon" },
          }).catch((e) => console.error("[push] A3 failed", e));
        }

        {
          const target = await targets.getSlackTarget(groupId);
          if (target) {
            await slack
              .sendBlock({
                headerText: isReminderOnly
                  ? "⏰ Sắp đến mốc nhắc chốt điểm danh"
                  : "⏰ Sắp đóng cổng điểm danh",
                bodyMarkdown: isReminderOnly
                  ? `<!channel>\n📅 ${matchNoun.capitalized} *${slack.formatMatchDate(data.date)}*${
                      data.venueName ? `\n📍 ${data.venueName}` : ""
                    }\n\n📋 Mốc nhắc chốt lúc *${closingLabel}* — ⏳ còn *${remainingLabel}*\n👥 Hiện đã có *${attCount} người* điểm danh.\n\n🏃 Ai chưa điểm danh vào cập nhật sớm để chốt số lượng sân nhé! (Cổng điểm danh vẫn mở sau mốc này)`
                  : `<!channel>\n📅 ${matchNoun.capitalized} *${slack.formatMatchDate(data.date)}*${
                      data.venueName ? `\n📍 ${data.venueName}` : ""
                    }\n\n🚪 Cổng đóng lúc *${closingLabel}* — ⏳ còn *${remainingLabel}*\n👥 Hiện đã có *${attCount} người* điểm danh.\n\n🏃 Ai chưa điểm danh thì vào nhanh nhé!`,
                cta: {
                  label: "Điểm danh ngay",
                  url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
                  style: "primary",
                },
                fallbackText: isReminderOnly
                  ? "Sắp đến mốc nhắc chốt điểm danh"
                  : "Sắp đóng cổng điểm danh",
              }, target)
              .catch((e) => console.error("[slack] A3 failed", e));
          }
        }

        await docSnap.ref.update({
          attendanceWarnedNotified: true,
          attendanceWarnedAt: FieldValue.serverTimestamp(),
        });
      }

      // A4 — đã đóng (now >= closingTime)
      if (!data.attendanceClosedNotified && now >= closing) {
        const attSnap = await db
          .collection("matches")
          .doc(matchId)
          .collection("attendance")
          .get();
        const notAttSnap = await db
          .collection("matches")
          .doc(matchId)
          .collection("not_attending")
          .get();

        const attendees = attSnap.docs.map(
          (d) => d.data().memberName || "Không rõ"
        );

        const isReminderOnly = Boolean(data.attendanceReminderOnly);
        await getMemberNotifier(db)
          .sendMatchClosed({
            groupId,
            match: data,
            groupData,
            attendingCount: attSnap.size,
            notAttendingCount: notAttSnap.size,
            isReminderOnly,
          })
          .catch((e) => console.error("[memberNotifier] A4 failed", e));

        const a4Tokens = await collectGroupTokens(groupId);
        if (a4Tokens.length > 0) {
          await sendPushToTokens(a4Tokens, {
            notification: {
              title: isReminderOnly ? "📋 Mốc chốt sân" : "🔒 Đã đóng điểm danh",
              body: `${matchNoun.capitalized} ${slack.formatMatchDateOnly(data.date)}: ${attSnap.size} người tham gia.`,
            },
            data: { matchId, type: "attendance_closed" },
          }).catch((e) => console.error("[push] A4 failed", e));
        }

        {
          const target = await targets.getSlackTarget(groupId);
          if (target) {
            await slack
              .sendBlock({
                headerText: isReminderOnly
                  ? "📋 Tình hình điểm danh (Mốc chốt sân)"
                  : "🔒 Đã chốt danh sách điểm danh",
                bodyMarkdown: isReminderOnly
                  ? `📅 ${matchNoun.capitalized} *${slack.formatMatchDate(data.date)}*${
                      data.venueName ? `\n📍 ${data.venueName}` : ""
                    }\n\n👥 *${attSnap.size} người tham gia*${
                      attendees.length > 0
                        ? `:\n${attendees.map((n) => `   👤 ${n}`).join("\n")}`
                        : ""
                    }${notAttSnap.size > 0 ? `\n\n🚫 _Báo vắng: ${notAttSnap.size} người_` : ""}\n\n💡 Cổng điểm danh vẫn tiếp tục mở để anh em đăng ký thêm.\n${sportEmoji} Hẹn anh em ra sân!`
                  : `📅 ${matchNoun.capitalized} *${slack.formatMatchDate(data.date)}*${
                      data.venueName ? `\n📍 ${data.venueName}` : ""
                    }\n\n👥 *${attSnap.size} người tham gia*${
                      attendees.length > 0
                        ? `:\n${attendees.map((n) => `   👤 ${n}`).join("\n")}`
                        : ""
                    }${notAttSnap.size > 0 ? `\n\n🚫 _Báo vắng: ${notAttSnap.size} người_` : ""}\n\n${sportEmoji} Hẹn anh em ra sân!`,
                fallbackText: isReminderOnly
                  ? `Mốc chốt sân: ${attSnap.size} người tham gia`
                  : `Chốt ${attSnap.size} người tham gia`,
                ...(isReminderOnly
                  ? {
                      cta: {
                        label: "Điểm danh tiếp",
                        url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
                        style: "primary",
                      },
                    }
                  : {}),
              }, target)
              .catch((e) => console.error("[slack] A4 failed", e));
          }
        }

        await docSnap.ref.update({
          attendanceClosedNotified: true,
          attendanceClosedAt: FieldValue.serverTimestamp(),
        });
      }
    }
  }
);

/**
 * B1 — flush ATTEND queue. Gom các lần điểm danh trong cửa sổ thành 1 message.
 * Schedule: cfg.ATTEND_BATCH_MINUTES.
 */
exports.flushAttendQueue = onSchedule(
  {
    schedule: `every ${cfg.ATTEND_BATCH_MINUTES} minutes`,
    timeZone: TZ,
  },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const staleCutoff = new Date(
      Date.now() - cfg.QUEUE_STALE_HOURS * 60 * 60 * 1000
    );
    const snap = await db
      .collection("slackQueue")
      .where("type", "==", "ATTEND")
      .get();
    if (snap.empty) return;

    const byMatch = new Map();
    const staleDocs = [];
    snap.forEach((d) => {
      const data = d.data();
      const enqueuedAt = data.enqueuedAt?.toDate?.();
      if (enqueuedAt && enqueuedAt < staleCutoff) {
        staleDocs.push(d.ref);
        return;
      }
      const key = `${groupIdOf(data)}:${data.matchId}`;
      if (!byMatch.has(key))
        byMatch.set(key, {
          groupId: groupIdOf(data),
          matchId: data.matchId,
          matchDateLabel: data.matchDateLabel,
          names: [],
          docs: [],
        });
      byMatch.get(key).names.push(data.memberName);
      byMatch.get(key).docs.push(d.ref);
    });

    for (const [, group] of byMatch) {
      const matchId = group.matchId;
      const groupId = group.groupId;
      const attSnap = await db
        .collection("matches")
        .doc(matchId)
        .collection("attendance")
        .get();
      const totalAttended = attSnap.size;
      const namesText = group.names.map((n) => `• ${n}`).join("\n");

      // Delete first to avoid duplicate on retry.
      const batch = db.batch();
      group.docs.forEach((ref) => batch.delete(ref));
      await batch.commit();

      {
        const target = await targets.getSlackTarget(groupId);
        if (target) {
          await slack
            .sendBlock({
              headerText: `✅ ${group.names.length} người vừa điểm danh`,
              bodyMarkdown: `📅 Trận *${group.matchDateLabel}*\n\n${namesText}\n\n👥 Tổng đã điểm danh: *${totalAttended} người*\n\n🙌 Ai chưa điểm danh thì vào nhé!`,
              cta: {
                label: "Điểm danh ngay",
                url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
                style: "primary",
              },
              fallbackText: `${group.names.length} người vừa điểm danh`,
            }, target)
            .catch((e) => console.error("[slack] flushAttend failed", e));
        }
      }
    }

    if (staleDocs.length > 0) {
      const staleBatch = db.batch();
      staleDocs.forEach((ref) => staleBatch.delete(ref));
      await staleBatch.commit();
      console.log(`[slack] Deleted ${staleDocs.length} stale ATTEND items`);
    }
  }
);

/**
 * B2 — flush NOT_ATTEND + CANCEL_NOT_ATTEND.
 * Schedule: cfg.ATTENDANCE_CHANGE_BATCH_MINUTES.
 * CANCEL_ATTEND is sent immediately at the endpoint, not queued here.
 */
exports.flushAttendanceChangeQueue = onSchedule(
  {
    schedule: `every ${cfg.ATTENDANCE_CHANGE_BATCH_MINUTES} minutes`,
    timeZone: TZ,
  },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const staleCutoff = new Date(
      Date.now() - cfg.QUEUE_STALE_HOURS * 60 * 60 * 1000
    );
    const snap = await db
      .collection("slackQueue")
      .where("type", "in", ["NOT_ATTEND", "CANCEL_NOT_ATTEND"])
      .get();
    if (snap.empty) return;

    const byMatch = new Map();
    const staleDocs = [];
    snap.forEach((d) => {
      const data = d.data();
      const enqueuedAt = data.enqueuedAt?.toDate?.();
      if (enqueuedAt && enqueuedAt < staleCutoff) {
        staleDocs.push(d.ref);
        return;
      }
      const key = `${groupIdOf(data)}:${data.matchId}`;
      if (!byMatch.has(key))
        byMatch.set(key, {
          groupId: groupIdOf(data),
          matchId: data.matchId,
          matchDateLabel: data.matchDateLabel,
          notAttend: [],
          cancelNotAttend: [],
          docs: [],
        });
      const group = byMatch.get(key);
      if (data.type === "NOT_ATTEND") group.notAttend.push(data.memberName);
      else group.cancelNotAttend.push(data.memberName);
      group.docs.push(d.ref);
    });

    for (const [, group] of byMatch) {
      const groupId = group.groupId;
      const sections = [];
      if (group.notAttend.length > 0) {
        sections.push(
          `🚫 *Báo vắng:*\n${group.notAttend.map((n) => `   👤 ${n}`).join("\n")}`
        );
      }
      if (group.cancelNotAttend.length > 0) {
        sections.push(
          `↩️ *Hủy báo vắng:*\n${group.cancelNotAttend
            .map((n) => `   👤 ${n}`)
            .join("\n")}`
        );
      }
      if (sections.length === 0) continue;

      const headerText = "📝 Cập nhật báo vắng";

      // Delete first to avoid duplicate on retry.
      const batch = db.batch();
      group.docs.forEach((ref) => batch.delete(ref));
      await batch.commit();

      {
        const target = await targets.getSlackTarget(groupId);
        if (target) {
          await slack
            .sendBlock({
              headerText,
              bodyMarkdown: `📅 Trận *${group.matchDateLabel}*\n\n${sections.join("\n\n")}`,
              fallbackText: headerText,
            }, target)
            .catch((e) => console.error("[slack] flushChange failed", e));
        }
      }
    }

    if (staleDocs.length > 0) {
      const staleBatch = db.batch();
      staleDocs.forEach((ref) => staleBatch.delete(ref));
      await staleBatch.commit();
      console.log(`[slack] Deleted ${staleDocs.length} stale change items`);
    }
  }
);

/**
 * B3 — flush payment queue. Gom các lần thanh toán trong cửa sổ thành 1 message.
 * Schedule: cfg.PAYMENT_BATCH_MINUTES.
 */
exports.flushPaymentQueue = onSchedule(
  {
    schedule: `every ${cfg.PAYMENT_BATCH_MINUTES} minutes`,
    timeZone: TZ,
  },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const snap = await db.collection("paymentQueue").get();
    if (snap.empty) return;

    const byGroup = new Map();
    snap.forEach((doc) => {
      const groupId = groupIdOf(doc.data());
      if (!byGroup.has(groupId)) byGroup.set(groupId, []);
      byGroup.get(groupId).push(doc);
    });
    for (const [groupId, groupDocs] of byGroup) {
    const payments = [];
    const affectedMatchIds = new Set();
    const docsToDelete = [];

    groupDocs.forEach((doc) => {
      const data = doc.data();
      payments.push({
        memberId: data.memberId || null,
        memberName: data.memberName,
        totalPaid: data.totalPaid,
      });
      if (Array.isArray(data.affectedMatchIds)) {
        data.affectedMatchIds.forEach((id) => affectedMatchIds.add(id));
      }
      docsToDelete.push(doc.ref);
    });

    // Delete processed queue items first to prevent duplicate notifications on retry
    const batch = db.batch();
    docsToDelete.forEach((ref) => batch.delete(ref));
    await batch.commit();

    // Group payments by memberName and sum totalPaid
    const paymentGroupMap = new Map();
    payments.forEach((p) => {
      const existing = paymentGroupMap.get(p.memberName) || {
        memberId: p.memberId,
        total: 0,
      };
      paymentGroupMap.set(p.memberName, {
        memberId: existing.memberId || p.memberId,
        total: existing.total + p.totalPaid,
      });
    });

    // Resolve member names & avatars for payers (best-effort)
    const payerAvatarById = new Map();
    const payerAvatarByName = new Map();
    const payerNameById = new Map();
    try {
      const mSnap = await db.collection("members").where("groupId", "==", groupId).get();
      mSnap.forEach((m) => {
        const md = m.data();
        if (md.name) payerNameById.set(m.id, md.name);
        if (md.avatarUrl) {
          payerAvatarById.set(m.id, md.avatarUrl);
          if (md.name) payerAvatarByName.set(md.name, md.avatarUrl);
        }
      });
    } catch (e) {
      console.warn("[slack] C1 avatar lookup failed:", e.message);
    }

    let groupOwnerName = "";
    try {
      const gSnap = await db.collection("groups").doc(groupId).get();
      if (gSnap.exists) groupOwnerName = gSnap.data().ownerDisplayName || "";
    } catch (e) {
      console.warn("[slack] group owner lookup failed:", e.message);
    }

    const paymentBlocks = Array.from(paymentGroupMap.entries())
      .slice(0, 40)
      .map(([name, info]) =>
        slack.buildMemberContextBlock({
          name,
          avatarUrl:
            (info.memberId && payerAvatarById.get(info.memberId)) ||
            payerAvatarByName.get(name),
          text: `*${name}* đã trả 💰 *${slack.formatVnd(info.total)} VND*`,
        })
      );

    // Compute status for all affected matches
    const matchIdsArr = Array.from(affectedMatchIds);
    const matchSummaries = await Promise.all(
      matchIdsArr.map(async (mId) => {
        const matchSnap = await db.collection("matches").doc(mId).get();
        const sharesSnap = await db
          .collection("matches")
          .doc(mId)
          .collection("shares")
          .get();

        let pendingCount = 0;
        let pendingAmount = 0;
        let totalCount = 0;
        sharesSnap.forEach((s) => {
          const d = s.data();
          totalCount += 1;
          if (d.status === "PENDING") {
            pendingCount += 1;
            pendingAmount += d.amount || 0;
          }
        });

        const matchData = matchSnap.exists ? matchSnap.data() : null;
        const fullyPaid = totalCount > 0 && pendingCount === 0;
        const isPaidOut = matchData?.payoutStatus === "PAID_OUT";
        const payerName =
          matchData?.paidByMemberName ||
          (matchData?.paidByMemberId && payerNameById.get(matchData.paidByMemberId)) ||
          (!matchData?.paidByMemberId ? groupOwnerName : "") ||
          "";
        const paidOutAtLabel =
          isPaidOut && matchData?.paidOutAt ? slack.formatTimestamp(matchData.paidOutAt) : "";
        const transferMemo =
          isPaidOut &&
          matchData?.payoutTransferMemo &&
          String(matchData?.payoutNote || "").includes(matchData.payoutTransferMemo)
            ? matchData.payoutTransferMemo
            : "";
        const payoutNetLabel =
          isPaidOut && Number(matchData?.payoutNetAmount) > 0
            ? slack.formatVnd(Number(matchData.payoutNetAmount))
            : "";

        return {
          matchId: mId,
          matchData,
          pendingCount,
          pendingAmount,
          totalCount,
          fullyPaid,
          isPaidOut,
          payerName,
          paidOutAtLabel,
          transferMemo,
          payoutNetLabel,
        };
      })
    );

    // Build consolidated match summaries
    const matchLines = matchSummaries.map((s) => {
      const dateLabel = slack.formatMatchDate(s.matchData?.date);
      const refundTag = s.matchData
        ? s.isPaidOut
          ? s.fullyPaid
            ? " · ✅ Đã hoàn ứng"
            : " · ✅ Đã hoàn ứng sớm"
          : " · ⏳ Chưa hoàn ứng"
        : "";
      if (s.fullyPaid) {
        return `🎉 📅 *${dateLabel}*: đã thu đủ ✅${refundTag}`;
      }
      return `📅 *${dateLabel}*: còn ${s.pendingCount}/${
        s.totalCount
      } chưa trả (💰 *${slack.formatVnd(s.pendingAmount)} VND*)${refundTag}`;
    });

    // Send C1: Batched payment summary
    {
      const target = await targets.getSlackTarget(groupId);
      if (target) {
        await slack
          .sendBlock({
            headerText: "💵 Cập nhật thanh toán",
            extraBlocks: paymentBlocks,
            footerMarkdown: matchLines.join("\n"),
            fallbackText: `Có ${payments.length} lượt thanh toán mới`,
          }, target)
          .catch((e) => console.error("[slack] Batched C1 failed", e));
      }
    }

    // Send C2 for each match that just became fully paid
    for (const s of matchSummaries) {
      if (!s.fullyPaid) continue;
      if (s.matchData?.fullyPaidNotified) continue;

      const matchTotal = s.matchData?.totalAmount || 0;
      const payerSuffix = s.payerName ? ` (${escapeSlackMrkdwn(s.payerName)})` : "";
      const refundLine = s.isPaidOut
        ? `💸 Hoàn ứng${payerSuffix}: *✅ Đã hoàn*${
            s.paidOutAtLabel ? ` (${s.paidOutAtLabel})` : ""
          }${s.payoutNetLabel ? ` · ${s.payoutNetLabel} VND` : ""}${
            s.transferMemo ? ` · Mã: \`${s.transferMemo}\`` : ""
          }`
        : `💸 Hoàn ứng${payerSuffix}: *⏳ Chưa hoàn*`;
      const refundFallback = s.isPaidOut ? "Đã hoàn ứng" : "Chưa hoàn ứng";
      {
        const target = await targets.getSlackTarget(groupId);
        if (target) {
          await slack
            .sendBlock({
              headerText: "🎉 Trận đã thu đủ tiền!",
              bodyMarkdown: `📅 *${slack.formatMatchDate(s.matchData?.date)}*${
                s.matchData?.venueName ? `\n📍 ${s.matchData.venueName}` : ""
              }\n\n💰 Tổng thu: *${slack.formatVnd(matchTotal)} VND*\n👥 ${
                s.totalCount
              } người\n${refundLine}\n\n🎊 Cảm ơn cả đội đã thanh toán đầy đủ!`,
              fallbackText: `Trận ${slack.formatMatchDate(
                s.matchData?.date
              )} đã thu đủ — ${refundFallback}`,
            }, target)
            .then(async () => {
              await db
                .collection("matches")
                .doc(s.matchId)
                .update({ fullyPaidNotified: true })
                .catch((e) =>
                  console.error(
                    `[slack] Failed to update fullyPaidNotified for match ${s.matchId}`,
                    e
                  )
                );
            })
            .catch((e) => console.error("[slack] C2 failed", e));
        }
      }
    }
      }
  }
);

/**
 * C3 — Nhắc nợ định kỳ. Schedule: cfg.DEBT_REMINDER_CRON.
 * Chỉ tính các trận đã PUBLISHED và còn share PENDING.
 */
exports.debtReminder = onSchedule(
  { schedule: cfg.DEBT_REMINDER_CRON, timeZone: TZ },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });

    // Step 1: get PUBLISHED matches
    const matchesSnap = await db
      .collection("matches")
      .where("status", "==", "PUBLISHED")
      .get();

    if (matchesSnap.empty) {
      console.log("[C3] No published matches");
      return;
    }

    // Build map: matchId -> { dateLabel, venueName }
    const matchesByGroup = new Map();
    matchesSnap.forEach((doc) => {
      const groupId = groupIdOf(doc.data());
      if (!matchesByGroup.has(groupId)) matchesByGroup.set(groupId, []);
      matchesByGroup.get(groupId).push(doc);
    });
    for (const [groupId, groupMatches] of matchesByGroup) {
    const matchMeta = new Map();
    groupMatches.forEach((d) => {
      const data = d.data();
      if (data.isDeleted) return;
      matchMeta.set(d.id, {
        dateLabel: slack.formatMatchDate(data.date),
        venueName: data.venueName || null,
      });
    });

    if (matchMeta.size === 0) continue;

    // Step 2: get all PENDING shares across published matches
    const pendingSnap = await db
      .collectionGroup("shares")
      .where("status", "==", "PENDING")
      .get();

    if (pendingSnap.empty) {
      console.log("[C3] No pending shares");
      continue;
    }

    // Group by memberId, only include shares from published matches
    const byMember = new Map();
    pendingSnap.forEach((d) => {
      const data = d.data();
      if (groupIdOf(data) !== groupId) return;
      const matchId = data.matchId || d.ref.parent.parent?.id;
      if (!matchId || !matchMeta.has(matchId)) return;
      if (!byMember.has(data.memberId)) {
        byMember.set(data.memberId, { items: [], total: 0 });
      }
      const grp = byMember.get(data.memberId);
      grp.items.push({
        matchId,
        dateLabel: matchMeta.get(matchId).dateLabel,
        amount: data.amount || 0,
      });
      grp.total += data.amount || 0;
    });

    if (byMember.size === 0) {
      console.log("[C3] No member owes anything for published matches");
      continue;
    }

    // Resolve member names
    const memberIds = Array.from(byMember.keys());
    const nameMap = new Map();
    const avatarMap = new Map();
    // Firestore "in" supports up to 30 elements per query
    for (const chunk of chunkArray(memberIds, 30)) {
      const memberSnap = await db
        .collection("members")
        .where(FieldPath.documentId(), "in", chunk)
        .get();
      memberSnap.forEach((m) => {
        if (groupIdOf(m.data()) === groupId) {
          nameMap.set(m.id, m.data().name || "Không rõ");
          if (m.data().avatarUrl) avatarMap.set(m.id, m.data().avatarUrl);
        }
      });
    }

    // Build message — sort by total desc
    const sorted = Array.from(byMember.entries()).sort(
      (a, b) => b[1].total - a[1].total
    );
    const grandTotal = sorted.reduce((s, [, g]) => s + g.total, 0);

    // Telegram 1-on-1 debt reminders: each debtor receives ONLY their own unpaid items.
    const groupSnapForDebt = await db.collection("groups").doc(groupId).get();
    const groupDataForDebt = groupSnapForDebt.exists ? groupSnapForDebt.data() : null;
    const memberNotifier = getMemberNotifier(db);
    for (const [memberId, g] of sorted) {
      await memberNotifier
        .sendMemberDebt({
          groupId,
          memberId,
          memberName: nameMap.get(memberId) || "",
          items: g.items,
          total: g.total,
          groupData: groupDataForDebt,
        })
        .catch((e) => console.error(`[memberNotifier] debt reminder failed for ${memberId}`, e));
    }

    const debtorBlocks = sorted.map(([memberId, g]) => {
      const name = nameMap.get(memberId) || "Không rõ";
      const itemLines = g.items
        .map(
          (it) => `   📅 ${it.dateLabel}: 💰 ${slack.formatVnd(it.amount)} VND`
        )
        .join("\n");
      return slack.buildMemberContextBlock({
        name,
        avatarUrl: avatarMap.get(memberId),
        text: `*${name}* — 💰 *${slack.formatVnd(g.total)} VND*\n${itemLines}`,
      });
    });

    const headerMd = `<!here>\n💸 Còn *${sorted.length} người* nợ — tổng 💰 *${slack.formatVnd(
      grandTotal
    )} VND*\n\n🙏 Anh em vào thanh toán giúp nhé!`;

    // Slack allows max 50 blocks per message — chunk safely at 40 debtor blocks
    const BLOCKS_PER_MSG = 40;
    const blockChunks = [];
    for (let i = 0; i < debtorBlocks.length; i += BLOCKS_PER_MSG) {
      blockChunks.push(debtorBlocks.slice(i, i + BLOCKS_PER_MSG));
    }

    // First message has header + CTA; followups labelled (cont.)
    for (let i = 0; i < blockChunks.length; i++) {
      const isFirst = i === 0;
      {
        const target = await targets.getSlackTarget(groupId);
        if (target) {
          await slack
            .sendBlock({
              headerText: isFirst
                ? "📌 Nhắc nợ định kỳ"
                : `📌 Nhắc nợ định kỳ (tiếp ${i + 1}/${blockChunks.length})`,
              ...(isFirst ? { bodyMarkdown: headerMd } : {}),
              extraBlocks: blockChunks[i],
              ...(isFirst
                ? {
                    cta: {
                      label: "💳 Vào thanh toán",
                      url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/pay`,
                      style: "primary",
                    },
                  }
                : {}),
              fallbackText: "Nhắc nợ định kỳ",
            }, target)
            .catch((e) => console.error("[slack] C3 failed", e));
        }
      }
    }
      }
  }
);

/**
 * A-daily — Nhắc nhở điểm danh hàng ngày/cách ngày.
 * Logic:
 *  - Còn ≤ REMINDER_DAILY_THRESHOLD_DAYS ngày: nhắc mỗi ngày.
 *  - Còn nhiều hơn: nhắc cách ngày (mỗi 2 ngày).
 *  - Bỏ qua nếu match đã đến mốc A3 (≤ 4h trước close) — A3 đảm nhận.
 *  - Bỏ qua nếu đã nhắc hôm nay (idempotent qua field lastDailyReminderDate).
 */
exports.dailyAttendanceReminder = onSchedule(
  { schedule: cfg.DAILY_REMINDER_CRON, timeZone: TZ },
  async () => {
    const db = admin.firestore();
    const targets = createGroupTargets({ db, env: process.env });
    const now = new Date();
    // YYYY-MM-DD in TZ — cron fires at 9 AM ICT so UTC date usually matches,
    // but we anchor on TZ explicitly to stay correct if cron timing changes.
    const todayKey = now.toLocaleDateString("en-CA", { timeZone: TZ });
    const a3WindowMs = cfg.ATTENDANCE_WARN_HOURS_BEFORE_CLOSE * 60 * 60 * 1000;

    const pendingSnap = await db
      .collection("matches")
      .where("status", "==", "PENDING")
      .get();

    if (pendingSnap.empty) {
      console.log("[daily-reminder] No pending matches");
      return;
    }

    const groupMap = new Map();
    for (const docSnap of pendingSnap.docs) {
      const data = docSnap.data();
      const groupId = groupIdOf(data);
      if (data.isDeleted) continue;
      if (!data.date?.toDate) continue;

      let groupData = groupMap.get(groupId);
      if (!groupData) {
        const gSnap = await db.collection("groups").doc(groupId).get();
        groupData = gSnap.exists ? gSnap.data() : {};
        groupMap.set(groupId, groupData);
      }
      const sportEmoji = getGroupEmoji(groupData);
      const matchNoun = getMatchNoun(groupData?.sport);

      const matchDate = data.date.toDate();
      const closing = computeClosingTime(matchDate, data.attendanceCloseHours);

      // Skip if A3 will fire (or has fired) — avoid duplicate noise near close.
      if (closing && closing - now <= a3WindowMs) continue;
      // Skip if past closing time entirely.
      if (closing && now >= closing) continue;

      // Days until match (rounded so "today" is 0, "tomorrow" is 1).
      // Anchor at TZ midnight — server runs UTC, naive setHours zeros UTC and
      // mis-counts matches that fall in the early-morning ICT hours.
      const matchDayStart = startOfDayInTz(matchDate, TZ);
      const todayStart = startOfDayInTz(now, TZ);
      const daysUntil = Math.round(
        (matchDayStart - todayStart) / (24 * 60 * 60 * 1000)
      );
      if (daysUntil < 0) continue;

      // Decide whether to fire today.
      const lastReminded = data.lastDailyReminderDate || null;
      if (lastReminded === todayKey) continue;

      let shouldFire = false;
      if (daysUntil <= cfg.REMINDER_DAILY_THRESHOLD_DAYS) {
        // Daily — fire every day in this window.
        shouldFire = true;
      } else {
        // Every-other-day — only fire if it's been ≥ 2 days since last reminder.
        if (!lastReminded) {
          shouldFire = true;
        } else {
          // Parse stored YYYY-MM-DD as TZ midnight, then compare in same frame.
          const lastDate = startOfDayInTz(
            new Date(`${lastReminded}T12:00:00Z`),
            TZ
          );
          const daysSinceLast = Math.round(
            (todayStart - lastDate) / (24 * 60 * 60 * 1000)
          );
          if (daysSinceLast >= 2) shouldFire = true;
        }
      }

      if (!shouldFire) continue;

      // Gather attendance.
      const matchId = docSnap.id;
      const [attSnap, notAttSnap] = await Promise.all([
        db.collection("matches").doc(matchId).collection("attendance").get(),
        db.collection("matches").doc(matchId).collection("not_attending").get(),
      ]);

      const sufficientCount = typeof data.sufficientPlayerCount === "number" ? data.sufficientPlayerCount : 14;
      if (attSnap.size >= sufficientCount) {
        console.log(`Skipping daily attendance reminder for match ${matchId} because attendance count ${attSnap.size} is >= sufficientPlayerCount threshold ${sufficientCount}`);
        await docSnap.ref.update({ lastDailyReminderDate: todayKey });
        continue;
      }

      // Telegram 1-on-1 match reminder: only subscribed members NOT in attendance or not_attending.
      const excludedMemberIds = new Set([
        ...attSnap.docs.map((d) => d.id),
        ...notAttSnap.docs.map((d) => d.id),
      ]);
      await getMemberNotifier(db)
        .sendMatchReminder({
          groupId,
          matchId,
          match: data,
          groupData,
          excludedMemberIds,
          daysUntil,
          attendingCount: attSnap.size,
        })
        .catch((e) => console.error("[memberNotifier] daily match reminder failed", e));

      const attendeeNames = attSnap.docs
        .map((d) => d.data().memberName || "Không rõ")
        .sort((a, b) => a.localeCompare(b, "vi"));

      // Compose label.
      const daysLabel =
        daysUntil === 0
          ? "🚨 *Hôm nay*"
          : daysUntil === 1
            ? "⏰ *Ngày mai*"
            : `📆 Còn *${daysUntil} ngày*`;

      // Mention strategy: @channel if hôm nay, @here if ngày mai, none otherwise.
      const mention =
        daysUntil === 0 ? "<!channel>\n" : daysUntil === 1 ? "<!here>\n" : "";

      const attendeesSection =
        attSnap.size > 0
          ? `\n\n✅ *Đã điểm danh ${attSnap.size} người:*\n${attendeeNames
              .map((n) => `   👤 ${n}`)
              .join("\n")}`
          : "\n\n😴 _Chưa có ai điểm danh._";

      const absentSection =
        notAttSnap.size > 0
          ? `\n\n🚫 _Báo vắng: ${notAttSnap.size} người_`
          : "";

      {
        const target = await targets.getSlackTarget(groupId);
        if (target) {
          await slack
            .sendBlock({
              headerText: `${sportEmoji} Nhắc nhở điểm danh`,
              bodyMarkdown: `${mention}📅 ${matchNoun.capitalized} *${slack.formatMatchDate(data.date)}*${
                data.venueName ? `\n📍 ${data.venueName}` : ""
              }\n\n${daysLabel} đến ${matchNoun.single}.${attendeesSection}${absentSection}\n\n🏃 Anh em check nhanh giúp nhé!`,
              cta: {
                label: "Điểm danh ngay",
                url: `${publicUrlFor(groupId, slack.PUBLIC_WEB_URL)}/attendance`,
                style: "primary",
              },
              fallbackText: `${sportEmoji} Nhắc nhở điểm danh ${matchNoun.single}`,
            }, target)
            .catch((e) => console.error("[slack] daily-reminder failed", e));
        }
      }

      await docSnap.ref.update({ lastDailyReminderDate: todayKey });
    }
  }
);

/**
 * Automated scheduled attendance match creation.
 * Runs hourly to check if any active group has a scheduled match configured for today's day/hour.
 */
exports.autoScheduledMatchCreation = onSchedule(
  {
    schedule: "0 * * * *",
    timeZone: TZ,
  },
  async () => {
    const db = admin.firestore();
    const { checkAndRunScheduledMatches } = require("./lib/scheduledMatches");
    try {
      const targets = createGroupTargets({ db, env: process.env });
      const results = await checkAndRunScheduledMatches({
        db,
        FieldValue,
        slack,
        targets,
        memberNotifier: getMemberNotifier(db),
        now: new Date(),
      });
      if (results.length > 0) {
        console.log("[autoScheduledMatchCreation] processed results:", results);
      }
    } catch (err) {
      console.error("[autoScheduledMatchCreation] failed", err);
    }
  }
);

