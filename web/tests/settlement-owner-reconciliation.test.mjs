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
