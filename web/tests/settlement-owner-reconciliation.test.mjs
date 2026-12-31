import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { loadCjs } from "./load-cjs.mjs";
import { startRouter } from "./http-harness.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { createFakeFirestore } from "./fake-firestore.mjs";

const require = createRequire(import.meta.url);
const groups = require("../../server/lib/groups.js");

async function setup(t, records) {
  const fake = createFakeFirestore(records);
  const { createPlatformRouter } = loadCjs("../../server/lib/platformRoutes.js", {
    "./settlement": loadCjs("../../server/lib/settlement.js"),
    "./auth": loadCjs("../../server/lib/auth.js"),
    "./groups": groups,
    "node:crypto": { randomInt: () => 0 },
  });
  const host = await startRouter(
    createPlatformRouter({ db: fake.db, auth: createFakeAuth().auth, FieldValue: fake.FieldValue }),
  );
  t.after(host.close);
  return {
    ...fake,
    async request(method, path, body, uid = "owner") {
      const res = await fetch(host.url + path, {
        method,
        headers: { Authorization: `Bearer uid:${uid}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    },
  };
}

test("ownerReconciliation includes owner-only groups (pendingCount=0) and separates PayOS, SYSTEM_AUTO, manual cash, and pending", async (t) => {
  const host = await setup(t, {
    "platformAccounts/owner": { role: "owner", status: "active", email: "owner@test.local", displayName: "Platform Owner" },
    "platformAccounts/mgr": { role: "user", status: "active", email: "mgr@test.local", displayName: "Manager Nam" },

    // Group B has ONLY an owner-fronted match (so pendingCount === 0 in Tab 1).
    "groups/badminton": { name: "Cầu Lông T5", sport: "badminton", status: "active", ownerUid: "mgr" },
    "members/b_owner": { groupId: "badminton", name: "Chủ Nền Tảng", accountUid: "owner", isPlatformOwner: true },
    "members/b_p1": { groupId: "badminton", name: "Anh PayOS" },
    "members/b_p2": { groupId: "badminton", name: "Minh Thu Tay" },
    "members/b_p3": { groupId: "badminton", name: "Hùng Chưa Trả" },
    "matches/m-owner-only": {
      groupId: "badminton",
      totalAmount: 400000,
      paidByMemberId: "b_owner",
      status: "PUBLISHED",
      date: "2026-12-03T10:00:00.000Z",
    },
    "matches/m-owner-only/shares/s_owner": {
      matchId: "m-owner-only", memberId: "b_owner", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "SYSTEM_AUTO",
    },
    "matches/m-owner-only/shares/s_p1": {
      matchId: "m-owner-only", memberId: "b_p1", amount: 100000, status: "PAID", channel: "PAYOS",
    },
    "matches/m-owner-only/shares/s_p2": {
      matchId: "m-owner-only", memberId: "b_p2", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "MANUAL",
    },
    "matches/m-owner-only/shares/s_p3": {
      matchId: "m-owner-only", memberId: "b_p3", amount: 100000, status: "PENDING",
    },

    // Group A has a match fronted by Manager Nam where Platform Owner also played (SYSTEM_AUTO).
    "groups/football": { name: "Football Club", sport: "football", status: "active", ownerUid: "mgr" },
    "members/f_mgr": { groupId: "football", name: "Nam Front", accountUid: "mgr" },
    "members/f_owner": { groupId: "football", name: "Chủ Nền Tảng", accountUid: "owner", isPlatformOwner: true },
    "members/f_p1": { groupId: "football", name: "Tuấn PayOS" },
    "matches/m-other-fronted": {
      groupId: "football",
      totalAmount: 300000,
      paidByMemberId: "f_mgr",
      status: "PUBLISHED",
      date: "2026-12-02T10:00:00.000Z",
    },
    "matches/m-other-fronted/shares/s_mgr": {
      matchId: "m-other-fronted", memberId: "f_mgr", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "SYSTEM_AUTO",
    },
    "matches/m-other-fronted/shares/s_owner": {
      matchId: "m-other-fronted", memberId: "f_owner", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "SYSTEM_AUTO",
    },
    "matches/m-other-fronted/shares/s_p1": {
      matchId: "m-other-fronted", memberId: "f_p1", amount: 100000, status: "PAID", channel: "PAYOS",
    },
  });

  const res = await host.request("GET", "/settlement/overview", null, "owner");
  assert.equal(res.status, 200);

  // Badminton group has pendingCount === 0 (nothing to refund to others), yet appears in ownerReconciliation.
  const badmintonGroup = res.data.groups.find((g) => g.groupId === "badminton");
  assert.equal(badmintonGroup.pendingCount, 0);

  const recon = res.data.ownerReconciliation;
  assert.ok(recon);
  assert.equal(recon.summary.frontedMatchesCount, 1);
  assert.equal(recon.summary.frontedGroupsCount, 1);
  assert.equal(recon.summary.totalFrontedGross, 400000);
  assert.equal(recon.summary.totalExpectedPayos, 300000);
  assert.equal(recon.summary.totalPayosInBank, 100000);
  assert.equal(recon.summary.totalManualCashOutsidePayos, 100000);
  assert.equal(recon.summary.totalPendingUncollected, 100000);
  assert.equal(recon.summary.totalMissingFromBank, 200000);
  assert.equal(recon.summary.ownerAutoPaidFrontedAmount, 100000);
  assert.equal(recon.summary.autoPaidOtherMatchesCount, 1);
  assert.equal(recon.summary.ownerAutoPaidOtherAmount, 100000);

  const fronted = recon.frontedMatches[0];
  assert.equal(fronted.id, "m-owner-only");
  assert.deepEqual(fronted.manualCashMembers, [{ memberId: "b_p2", name: "Minh Thu Tay", amount: 100000 }]);
  assert.deepEqual(fronted.pendingMembers, [{ memberId: "b_p3", name: "Hùng Chưa Trả", amount: 100000 }]);

  // Other-fronted match only attributes Platform Owner's share (100k), NOT Nam's deducted share (100k).
  const other = recon.autoPaidOtherMatches[0];
  assert.equal(other.id, "m-other-fronted");
  assert.equal(other.ownerAutoPaidAmount, 100000);
  assert.equal(other.systemAutoAmount, 200000);

  // Non-owner manager cannot see ownerReconciliation.
  const mgrRes = await host.request("GET", "/settlement/overview", null, "mgr");
  assert.equal(mgrRes.status, 200);
  assert.equal(mgrRes.data.ownerReconciliation, null);
});

test("closing an owner-fronted match leaves actualBankBalance unchanged and removes it from frontedMatches", async (t) => {
  const host = await setup(t, {
    "platformSettings/settlement": { actualBankBalance: 2000000 },
    "platformAccounts/owner": { role: "owner", status: "active", displayName: "Platform Owner" },
    "groups/badminton": { name: "Cầu Lông T5", sport: "badminton", status: "active", ownerUid: "owner" },
    "members/b_owner": { groupId: "badminton", name: "Platform Owner", accountUid: "owner", isPlatformOwner: true },
    "matches/m-close": { groupId: "badminton", totalAmount: 500000, paidByMemberId: "b_owner", status: "PUBLISHED", date: "2026-12-03T10:00:00.000Z" },
    "matches/m-close/shares/s1": { matchId: "m-close", memberId: "b_owner", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "SYSTEM_AUTO" },
  });

  const settle = await host.request("POST", "/settlement/batch-settle", { matchIds: ["m-close"], note: "Closed" }, "owner");
  assert.equal(settle.status, 200);
  assert.equal(settle.data.bankOutAmount, 0);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 2000000);

  const after = await host.request("GET", "/settlement/overview", null, "owner");
  assert.equal(after.data.ownerReconciliation.summary.frontedMatchesCount, 0);
});

test("settlement overview and history ignore test groups by default and enrich bankLedger before/after and anchor summary", async (t) => {
  const host = await setup(t, {
    "platformAccounts/owner": { role: "owner", status: "active", displayName: "Platform Owner" },
    "platformSettings/settlement": { actualBankBalance: 1150000 },
    "platformSettings/settlement/ledger/l1_set": {
      type: "set",
      source: "manual",
      amount: 1000000,
      delta: 0,
      balanceBefore: null,
      note: "Nhập số dư thực tế",
      createdAt: "2026-12-04T01:00:00.000Z",
    },
    "platformSettings/settlement/ledger/l2_in": {
      type: "in",
      source: "payos",
      amount: 250000,
      delta: 250000,
      balanceBefore: 1000000,
      orderCode: "998877",
      groupId: "real-grp",
      note: "PayOS webhook",
      createdAt: "2026-12-04T02:00:00.000Z",
    },
    "platformSettings/settlement/ledger/l3_out": {
      type: "out",
      source: "settle",
      amount: 100000,
      delta: -100000,
      balanceBefore: 1250000,
      groupId: "real-grp",
      note: "Hoàn tiền ứng sân",
      createdAt: "2026-12-04T03:00:00.000Z",
    },
    "paymentRequests/998877": { groupId: "real-grp", memberId: "m_real_1", orderCode: 998877, status: "PAID" },
    "members/m_real_1": { groupId: "real-grp", name: "Nguyễn Văn PayOS" },
    "groups/real-grp": { name: "Real Football", sport: "football", status: "active", ownerUid: "owner", isTest: false },
    "groups/test-flag": { name: "Sandbox Flag", sport: "football", status: "active", ownerUid: "owner", isTest: true },
    "groups/test-prefix": { name: "[Test] Badminton", sport: "badminton", status: "active", ownerUid: "owner" },
    "matches/m-test-1": { groupId: "test-flag", totalAmount: 900000, status: "PUBLISHED", date: "2026-12-04T01:00:00.000Z" },
    "matches/m-test-2": { groupId: "test-prefix", totalAmount: 800000, status: "PUBLISHED", payoutStatus: "PAID_OUT", paidOutAt: "2026-12-04T02:00:00.000Z" },
  });

  const overview = await host.request("GET", "/settlement/overview", null, "owner");
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.data.groups.map((g) => g.groupId), ["real-grp"]);
  assert.equal(overview.data.summary.totalPendingAmount, 0);

  const anchor = overview.data.bankAnchorSummary;
  assert.equal(anchor.anchorAmount, 1000000);
  assert.equal(anchor.payosInSinceAnchor, 250000);
  assert.equal(anchor.settleOutSinceAnchor, 100000);
  assert.equal(anchor.inCountSinceAnchor, 1);
  assert.equal(anchor.outCountSinceAnchor, 1);
  assert.equal(anchor.expectedBalance, 1150000);

  const inEntry = overview.data.bankLedger.find((e) => e.id === "l2_in");
  assert.equal(inEntry.balanceBefore, 1000000);
  assert.equal(inEntry.balanceAfter, 1250000);
  assert.equal(inEntry.groupName, "Real Football");
  assert.equal(inEntry.memberName, "Nguyễn Văn PayOS");

  const outEntry = overview.data.bankLedger.find((e) => e.id === "l3_out");
  assert.equal(outEntry.balanceBefore, 1250000);
  assert.equal(outEntry.balanceAfter, 1150000);

  const history = await host.request("GET", "/settlement/history", null, "owner");
  assert.equal(history.status, 200);
  assert.equal(history.data.history.length, 0);

  const withTest = await host.request("GET", "/settlement/overview?includeTest=true", null, "owner");
  assert.equal(withTest.data.groups.length, 3);
});

test("settlement history includes live share collection status for early-reimbursed matches", async (t) => {
  const host = await setup(t, {
    "platformAccounts/owner": { role: "owner", status: "active", email: "owner@test.local", displayName: "Platform Owner" },
    "groups/g1": { name: "Badminton", sport: "badminton", status: "active", ownerUid: "owner" },
    "matches/m-early": {
      groupId: "g1",
      totalAmount: 300000,
      status: "PUBLISHED",
      payoutStatus: "PAID_OUT",
      paidOutAt: "2026-12-31T08:00:00.000Z",
    },
    "matches/m-early/shares/s1": { memberId: "m1", amount: 150000, status: "PAID", channel: "PAYOS" },
    "matches/m-early/shares/s2": { memberId: "m2", amount: 150000, status: "PENDING" },
  });
  const history = await host.request("GET", "/settlement/history", null, "owner");
  assert.equal(history.status, 200);
  assert.equal(history.data.history.length, 1);
  const item = history.data.history[0];
  assert.equal(item.totalSharesCount, 2);
  assert.equal(item.pendingSharesCount, 1);
  assert.equal(item.pendingShareAmount, 150000);
  assert.equal(item.payosCollectedAmount, 150000);
  assert.equal(item.isFullyCollected, false);
});

test("early-reimbursed non-owner match missing PayOS appears in ownerReconciliation and keeps capital invariant", async (t) => {
  const paidOutAt = new Date().toISOString();
  const baseRecords = {
    "platformAccounts/owner": { role: "owner", status: "active", email: "owner@test.local", displayName: "Platform Owner" },
    "platformSettings/settlement": { actualBankBalance: 1498462 },
    "groups/badminton": { name: "Badminton", sport: "badminton", status: "active", ownerUid: "mgr" },
    "members/m_payer": { groupId: "badminton", name: "Thiên Sứ" },
    "members/m_p1": { groupId: "badminton", name: "An" },
    "members/m_p2": { groupId: "badminton", name: "Bình" },
    "matches/m-early": {
      groupId: "badminton",
      totalAmount: 1585000,
      paidByMemberId: "m_payer",
      status: "PUBLISHED",
      date: new Date().toISOString(),
      payoutStatus: "COLLECTING",
    },
    "matches/m-early/shares/s_payer": { memberId: "m_payer", amount: 100000, status: "PENDING" },
    "matches/m-early/shares/s_p1": { memberId: "m_p1", amount: 1130000, status: "PAID", channel: "PAYOS" },
    "matches/m-early/shares/s_p2": { memberId: "m_p2", amount: 255000, status: "PENDING" },
    "matches/m-early/shares/s_p3": { memberId: "m_p1", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "MANUAL" },
  };

  // Before early payout: 1,130,000 is held in bank for pending reimbursement.
  const hostBefore = await setup(t, baseRecords);
  const before = (await hostBefore.request("GET", "/settlement/overview", null, "owner")).data;
  const ownBefore = before.actualBankBalance - before.summary.totalPayosCollectedAmount + before.ownerReconciliation.summary.totalReceivableFromMembers;
  assert.equal(before.summary.totalPayosCollectedAmount, 1130000);
  assert.equal(before.ownerReconciliation.summary.earlyPayoutMatchesCount, 0);
  assert.equal(ownBefore, 368462);

  // After early payout of 1,485,000 (bank drops by 1,485,000 to 13,462).
  const hostAfter = await setup(t, {
    ...baseRecords,
    "platformSettings/settlement": { actualBankBalance: 13462 },
    "matches/m-early": {
      ...baseRecords["matches/m-early"],
      payoutStatus: "PAID_OUT",
      paidOutAt,
      payoutNetAmount: 1485000,
    },
  });
  const after = (await hostAfter.request("GET", "/settlement/overview", null, "owner")).data;
  assert.equal(after.summary.totalPayosCollectedAmount, 0);
  assert.equal(after.ownerReconciliation.summary.earlyPayoutMatchesCount, 1);
  assert.equal(after.ownerReconciliation.summary.earlyPayoutPendingUncollected, 255000);
  assert.equal(after.ownerReconciliation.summary.earlyPayoutManualCashOutsidePayos, 100000);
  assert.equal(after.ownerReconciliation.summary.earlyPayoutMissingFromBank, 355000);
  assert.equal(after.ownerReconciliation.summary.totalReceivableFromMembers, 355000);
  const ownAfter = after.actualBankBalance - after.summary.totalPayosCollectedAmount + after.ownerReconciliation.summary.totalReceivableFromMembers;
  assert.equal(ownAfter, ownBefore);
});

test("earlyPayoutMatches filters out old, manager-settled, bulk-cleaned, owner-manual shares, and supports close-early-reconciliation", async (t) => {
  const recentIso = new Date().toISOString();
  const oldIso = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const host = await setup(t, {
    "platformAccounts/owner": { role: "owner", status: "active", email: "owner@test.local", displayName: "Platform Owner" },
    "platformAccounts/mgr": { role: "user", status: "active", email: "mgr@test.local", displayName: "Manager Nam" },
    "platformSettings/settlement": { actualBankBalance: 500000 },
    "groups/g1": { name: "Badminton", sport: "badminton", status: "active", ownerUid: "mgr" },
    "members/m_owner": { groupId: "g1", name: "Super Admin", accountUid: "owner", isPlatformOwner: true },
    "members/m_mgr": { groupId: "g1", name: "Manager Nam", accountUid: "mgr" },
    "members/m_p1": { groupId: "g1", name: "Huy" },

    // 1. Old match (>60 days) with no fullyPaidNotified -> must NOT show up.
    "matches/m-old": {
      groupId: "g1", totalAmount: 200000, paidByMemberId: "m_mgr", status: "PUBLISHED",
      payoutStatus: "PAID_OUT", paidOutAt: oldIso, paidOutBy: "owner",
    },
    "matches/m-old/shares/s1": { memberId: "m_p1", amount: 200000, status: "PENDING" },

    // 2. Manager-settled recent match -> must NOT show up.
    "matches/m-mgr-settled": {
      groupId: "g1", totalAmount: 200000, paidByMemberId: "m_mgr", status: "PUBLISHED",
      payoutStatus: "PAID_OUT", paidOutAt: recentIso, paidOutBy: "mgr",
    },
    "matches/m-mgr-settled/shares/s1": { memberId: "m_p1", amount: 200000, status: "PENDING" },

    // 3. Bulk cleanup match -> must NOT show up.
    "matches/m-bulk": {
      groupId: "g1", totalAmount: 200000, paidByMemberId: "m_mgr", status: "PUBLISHED",
      payoutStatus: "PAID_OUT", paidOutAt: recentIso, paidOutBy: "owner", payoutBulkCleanup: true,
    },
    "matches/m-bulk/shares/s1": { memberId: "m_p1", amount: 200000, status: "PENDING" },

    // 4. Recent owner-settled match where Owner's own share was marked MANUAL (legacy, no SYSTEM_AUTO)
    // and only Huy has a manual cash share -> Owner share must NOT be in manualCashAmount.
    "matches/m-real-early": {
      groupId: "g1", totalAmount: 300000, paidByMemberId: "m_mgr", status: "PUBLISHED",
      payoutStatus: "PAID_OUT", paidOutAt: recentIso, paidOutBy: "owner", payoutPayerShareAmount: 100000,
    },
    "matches/m-real-early/shares/s_mgr": { memberId: "m_mgr", amount: 100000, status: "PAID", channel: "MANUAL" },
    "matches/m-real-early/shares/s_owner": { memberId: "m_owner", amount: 100000, status: "PAID", channel: "MANUAL" },
    "matches/m-real-early/shares/s_p1": { memberId: "m_p1", amount: 100000, status: "PAID", channel: "MANUAL", paidMethod: "MANUAL" },
  });

  const before = (await host.request("GET", "/settlement/overview", null, "owner")).data;
  assert.equal(before.ownerReconciliation.earlyPayoutMatches.length, 1);
  const early = before.ownerReconciliation.earlyPayoutMatches[0];
  assert.equal(early.id, "m-real-early");
  assert.equal(early.ownerAutoPaidAmount, 100000);
  assert.equal(early.manualCashAmount, 100000);
  assert.deepEqual(early.manualCashMembers, [{ memberId: "m_p1", name: "Huy", amount: 100000 }]);

  // Dismiss via close-early-reconciliation -> removed from list, bank untouched.
  const closeRes = await host.request("POST", "/settlement/close-early-reconciliation", { matchId: "m-real-early" }, "owner");
  assert.equal(closeRes.status, 200);
  assert.equal(closeRes.data.count, 1);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 500000);

  const after = (await host.request("GET", "/settlement/overview", null, "owner")).data;
  assert.equal(after.ownerReconciliation.earlyPayoutMatches.length, 0);
});
