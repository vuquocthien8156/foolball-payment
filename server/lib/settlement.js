// Shared settlement helpers: net refund math, payout recipient resolution and
// the platform bank balance ledger (platformSettings/settlement).

const getMatchGrossAmount = (m) => {
  if (Array.isArray(m?.expenseItems) && m.expenseItems.length > 0) {
    return m.expenseItems
      .filter((e) => e.type !== "SUBSIDY")
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }
  return Number(m?.totalAmount) || 0;
};

// Single source of truth for "how much must be refunded to the payer".
// - Owner payer (super admin fronted the money): nothing to refund.
// - Payer share paid via PayOS: the money is in the bank, refund the full gross.
// - Otherwise (unpaid, or MANUAL / SYSTEM_AUTO offset): deduct the payer share.
const computeNetPayout = ({ grossAmount, payerShare, isOwnerPayer }) => {
  const payerShareAmount = payerShare ? (Number(payerShare.amount) || 0) : 0;
  const payerSharePaid = payerShare ? (payerShare.status === "PAID" && payerShare.channel !== "MANUAL") : false;
  const netPayoutAmount = isOwnerPayer ? 0 : (payerSharePaid ? grossAmount : Math.max(0, grossAmount - payerShareAmount));
  return { payerShareAmount, payerSharePaid, netPayoutAmount };
};

const isOwnerMember = (member, ownerUids) =>
  Boolean(member && (member.isPlatformOwner || (member.accountUid && ownerUids.has(member.accountUid))));

const loadOwnerUids = async (db) => {
  const snap = await db.collection("platformAccounts").where("role", "==", "owner").get();
  return new Set(snap.docs.map((d) => d.id));
};

// Reads everything needed to settle one match and returns the same numbers the
// overview shows. `groupCache` avoids re-reading the same group.
const computeMatchSettlement = async ({ db, matchId, match, ownerUids, groupCache = new Map() }) => {
  const grossAmount = getMatchGrossAmount(match);
  let payerName = null;
  let isOwnerPayer = false;
  let payerShare = null;
  if (match.paidByMemberId) {
    const memDoc = await db.collection("members").doc(match.paidByMemberId).get();
    if (memDoc.exists) {
      payerName = memDoc.data().name;
      isOwnerPayer = isOwnerMember(memDoc.data(), ownerUids);
    }
    const sharesSnap = await db.collection(`matches/${matchId}/shares`).where("memberId", "==", match.paidByMemberId).get();
    if (!sharesSnap.empty) payerShare = sharesSnap.docs[0].data();
  } else if (match.groupId) {
    if (!groupCache.has(match.groupId)) {
      const gDoc = await db.collection("groups").doc(match.groupId).get();
      groupCache.set(match.groupId, gDoc.exists ? gDoc.data() : null);
    }
    const g = groupCache.get(match.groupId);
    payerName = (g && g.ownerDisplayName) || null;
    isOwnerPayer = Boolean(g && ownerUids.has(g.ownerUid || g.createdBy));
  }
  const net = computeNetPayout({ grossAmount, payerShare, isOwnerPayer });
  return { grossAmount, payerName, isOwnerPayer, ...net };
};

// Classify match shares into mutually exclusive money buckets so the Platform Owner
// can separate real PayOS bank inflows from SYSTEM_AUTO offsets, manual cash marks, and unpaid shares.
const summarizeMatchShares = ({ shares = [], membersMap = new Map(), ownerUidsSet = new Set(), paidByMemberId = null }) => {
  let collectedAmount = 0;
  let payosCollectedAmount = 0;
  let systemAutoAmount = 0;
  let ownerAutoPaidAmount = 0;
  let manualCashAmount = 0;
  let pendingShareAmount = 0;
  let totalShareAmount = 0;
  let pendingSharesCount = 0;
  let paidSharesCount = 0;
  let payerShare = null;
  const ownerAutoPaidMembers = [];
  const manualCashMembers = [];
  const pendingMembers = [];

  for (const s of shares) {
    const amt = Math.round(Number(s?.amount) || 0);
    totalShareAmount += amt;
    if (paidByMemberId && s.memberId === paidByMemberId) {
      payerShare = s;
    }
    const member = s?.memberId ? membersMap.get(s.memberId) : null;
    const memberName = member?.name || (s?.memberId ? `Thành viên #${String(s.memberId).slice(0, 6)}` : "Thành viên");
    const isOwner = isOwnerMember(member, ownerUidsSet);

    if (s?.status === "PAID") {
      collectedAmount += amt;
      paidSharesCount++;
      if (s.channel !== "MANUAL") {
        payosCollectedAmount += amt;
      } else if (s.paidMethod === "SYSTEM_AUTO") {
        systemAutoAmount += amt;
        if (isOwner) {
          ownerAutoPaidAmount += amt;
          ownerAutoPaidMembers.push({ memberId: s.memberId || null, name: memberName, amount: amt });
        }
      } else if (isOwner) {
        // Legacy or manual mark on Platform Owner's own share: never classify as manager-held cash.
        ownerAutoPaidAmount += amt;
        ownerAutoPaidMembers.push({ memberId: s.memberId || null, name: memberName, amount: amt });
      } else {
        manualCashAmount += amt;
        manualCashMembers.push({ memberId: s.memberId || null, name: memberName, amount: amt });
      }
    } else {
      pendingShareAmount += amt;
      pendingSharesCount++;
      pendingMembers.push({ memberId: s.memberId || null, name: memberName, amount: amt });
    }
  }

  return {
    collectedAmount,
    payosCollectedAmount,
    systemAutoAmount,
    ownerAutoPaidAmount,
    manualCashAmount,
    pendingShareAmount,
    totalShareAmount,
    pendingSharesCount,
    paidSharesCount,
    isFullyCollected: totalShareAmount > 0 ? pendingSharesCount === 0 : false,
    payerShare,
    ownerAutoPaidMembers,
    manualCashMembers,
    pendingMembers,
  };
};

const sortByDateDesc = (a, b) => {
  const tA = a.date ? new Date(a.date).getTime() : 0;
  const tB = b.date ? new Date(b.date).getTime() : 0;
  return tB - tA;
};

// Aggregate all open owner-fronted matches, early-reimbursed matches still missing
// PayOS bank inflows, and owner SYSTEM_AUTO shares across groups.
const buildOwnerReconciliation = (matches = [], earlyPayoutMatches = []) => {
  const frontedMatches = matches.filter((m) => m.isOwnerPayer).sort(sortByDateDesc);
  const autoPaidOtherMatches = matches
    .filter((m) => !m.isOwnerPayer && (m.ownerAutoPaidAmount || 0) > 0)
    .sort(sortByDateDesc);
  const openEarlyPayoutMatches = earlyPayoutMatches
    .filter((m) => !m.isOwnerPayer && (m.missingFromBankAmount || 0) > 0)
    .sort(sortByDateDesc);
  const frontedGroupIds = new Set(frontedMatches.map((m) => m.groupId).filter(Boolean));
  const sum = (list, key) => Math.round(list.reduce((acc, item) => acc + (Number(item[key]) || 0), 0));

  const totalPendingUncollected = sum(frontedMatches, "pendingShareAmount");
  const totalManualCashOutsidePayos = sum(frontedMatches, "manualCashAmount");
  const totalMissingFromBank = sum(frontedMatches, "missingFromBankAmount");

  const earlyPayoutPendingUncollected = sum(openEarlyPayoutMatches, "pendingShareAmount");
  const earlyPayoutManualCashOutsidePayos = sum(openEarlyPayoutMatches, "manualCashAmount");
  const earlyPayoutMissingFromBank = sum(openEarlyPayoutMatches, "missingFromBankAmount");

  return {
    summary: {
      frontedMatchesCount: frontedMatches.length,
      frontedGroupsCount: frontedGroupIds.size,
      autoPaidOtherMatchesCount: autoPaidOtherMatches.length,
      earlyPayoutMatchesCount: openEarlyPayoutMatches.length,
      totalFrontedGross: sum(frontedMatches, "grossAmount"),
      totalExpectedPayos: sum(frontedMatches, "expectedPayosAmount"),
      totalPayosInBank: sum(frontedMatches, "payosCollectedAmount"),
      totalPendingUncollected,
      totalManualCashOutsidePayos,
      totalMissingFromBank,
      earlyPayoutPendingUncollected,
      earlyPayoutManualCashOutsidePayos,
      earlyPayoutMissingFromBank,
      totalReceivablePending: totalPendingUncollected + earlyPayoutPendingUncollected,
      totalReceivableManualCash: totalManualCashOutsidePayos + earlyPayoutManualCashOutsidePayos,
      totalReceivableFromMembers: totalMissingFromBank + earlyPayoutMissingFromBank,
      ownerAutoPaidFrontedAmount: sum(frontedMatches, "ownerAutoPaidAmount"),
      ownerAutoPaidOtherAmount: sum(autoPaidOtherMatches, "ownerAutoPaidAmount"),
    },
    frontedMatches,
    earlyPayoutMatches: openEarlyPayoutMatches,
    autoPaidOtherMatches,
  };
};

// ---- Payout recipient (refund bank account) ----

const pickPayout = (data) => ({
  bankBin: data?.bankBin || "",
  bankName: data?.bankName || "",
  accountNumber: data?.accountNumber || "",
  accountHolder: data?.accountHolder || "",
  qrCodeUrl: data?.qrCodeUrl || "",
});
const isCompletePayout = (p) => Boolean(p && p.bankBin && p.accountNumber);

const normalizePayoutInput = (body = {}) => {
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  return {
    bankBin: text(body.bankBin),
    bankName: text(body.bankName),
    accountNumber: text(body.accountNumber),
    accountHolder: text(body.accountHolder).toUpperCase(),
    qrCodeUrl: text(body.qrCodeUrl),
  };
};

// Resolve where a match refund should be sent.
// Order: payer's own account payout -> (manager payer) group owner's account payout
// -> legacy group payout (groups/{gid}/settings/payout).
const createPayoutResolver = (db) => {
  const accountCache = new Map();
  const groupCache = new Map();
  const accountPayout = async (uid) => {
    if (!uid) return null;
    if (!accountCache.has(uid)) {
      const snap = await db.collection("platformAccounts").doc(uid).get();
      const data = snap.exists ? snap.data() : null;
      accountCache.set(uid, data && isCompletePayout(data.payout)
        ? { ...pickPayout(data.payout), accountHolder: data.payout.accountHolder || data.displayName || "" }
        : null);
    }
    return accountCache.get(uid);
  };
  const groupPayout = async (gid) => {
    if (!groupCache.has(gid)) {
      const snap = await db.collection("groups").doc(gid).collection("settings").doc("payout").get();
      const data = snap.exists ? pickPayout(snap.data()) : null;
      groupCache.set(gid, isCompletePayout(data) ? data : null);
    }
    return groupCache.get(gid);
  };
  return async ({ groupId, payerAccountUid, isManagerPayer, groupOwnerUid }) => {
    const accountUid = isManagerPayer ? groupOwnerUid : payerAccountUid;
    const own = await accountPayout(accountUid);
    if (own) return { ...own, source: "account" };
    const legacy = await groupPayout(groupId);
    if (legacy) return { ...legacy, source: "group" };
    return null;
  };
};

// ---- Bank balance ledger ----

const settlementRef = (db) => db.collection("platformSettings").doc("settlement");
const ledgerCol = (db) => settlementRef(db).collection("ledger");

// Must be called with a snapshot of platformSettings/settlement read earlier in
// the same transaction/batch flow. Only moves the balance when the super admin
// has anchored it with a real number; otherwise nothing is tracked.
const applyBankDelta = ({ writer, db, FieldValue, anchorSnap, ledgerId, entry }) => {
  const anchor = anchorSnap && anchorSnap.exists ? anchorSnap.data() : null;
  const amount = Math.round(Number(entry.amount) || 0);
  if (!anchor || typeof anchor.actualBankBalance !== "number" || !amount) return false;
  const delta = entry.type === "out" ? -amount : amount;
  writer.set(settlementRef(db), {
    actualBankBalance: FieldValue.increment(delta),
    autoUpdatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  const ref = ledgerId ? ledgerCol(db).doc(ledgerId) : ledgerCol(db).doc();
  writer.set(ref, {
    ...entry,
    amount,
    delta,
    balanceBefore: Math.round(anchor.actualBankBalance),
    createdAt: FieldValue.serverTimestamp(),
  });
  return true;
};

module.exports = {
  getMatchGrossAmount,
  computeNetPayout,
  computeMatchSettlement,
  summarizeMatchShares,
  buildOwnerReconciliation,
  isOwnerMember,
  loadOwnerUids,
  pickPayout,
  isCompletePayout,
  normalizePayoutInput,
  createPayoutResolver,
  settlementRef,
  ledgerCol,
  applyBankDelta,
};
