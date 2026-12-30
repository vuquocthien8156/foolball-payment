import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { loadCjs } from "./load-cjs.mjs";
import { startRouter } from "./http-harness.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { createFakeFirestore } from "./fake-firestore.mjs";

const require = createRequire(new URL("../../server/package.json", import.meta.url));
const express = require("express");

const groupsMod = loadCjs("../../server/lib/groups.js");
const authMod = loadCjs("../../server/lib/auth.js");
const settlementMod = loadCjs("../../server/lib/settlement.js");
const accountServiceMod = loadCjs("../../server/lib/accountService.js", { "./groups": groupsMod });
const accountRoutesMod = loadCjs("../../server/lib/accountRoutes.js", {
  "./auth": authMod,
  "./groups": groupsMod,
  "./settlement": settlementMod,
  "./accountService": accountServiceMod,
});
const groupRoutesMod = loadCjs("../../server/lib/groupRoutes.js", {
  "./auth": authMod,
  "./groups": groupsMod,
  "./settlement": settlementMod,
  "./accountService": accountServiceMod,
});
const platformRoutesMod = loadCjs("../../server/lib/platformRoutes.js", {
  "./auth": authMod,
  "./groups": groupsMod,
  "./settlement": settlementMod,
});
const publicRoutesMod = loadCjs("../../server/lib/publicRoutes.js", {
  "./groups": groupsMod,
  "./auth": authMod,
});

async function setup(t, initial = {}, users = []) {
  const fake = createFakeFirestore({
    "platformAccounts/owner": { role: "owner", status: "active", email: "owner@test.local", displayName: "Owner" },
    "platformAccounts/mgr": { role: "user", status: "active", email: "mgr@test.local", displayName: "Manager A" },
    "platformAccounts/mem": { role: "member", status: "active", username: "memone", email: "memone@acct.bunpay.local", displayName: "Member One", mustChangePassword: false },
    "usernames/memone": { uid: "mem" },
    "groups/group-a": { name: "Group A", kind: "sports", sport: "football", status: "active", ownerUid: "mgr" },
    "groups/group-b": { name: "Group B", kind: "shared_bills", status: "active", ownerUid: "owner" },
    "groupMembers/group-a_mgr": { groupId: "group-a", uid: "mgr", role: "manager", tabs: [] },
    "members/ma-1": { groupId: "group-a", name: "Alice" },
    "members/ma-2": { groupId: "group-a", name: "Bob" },
    "members/ma-owner": { groupId: "group-a", name: "Owner Player", accountUid: "owner" },
    "members/mb-1": { groupId: "group-b", name: "Alice Bill" },
    "members/mb-2": { groupId: "group-b", name: "Charlie Bill", accountUid: "mem" },
    ...initial,
  });

  const identity = createFakeAuth({
    users: [
      { uid: "owner", email: "owner@test.local" },
      { uid: "mgr", email: "mgr@test.local" },
      { uid: "mem", email: "memone@acct.bunpay.local" },
      ...users,
    ],
  });

  const app = express();
  app.use(express.json());
  app.use(accountRoutesMod.createAccountRouter({ db: fake.db, auth: identity.auth, FieldValue: fake.FieldValue }));
  app.use("/groups", groupRoutesMod.createGroupRouter({ db: fake.db, auth: identity.auth, FieldValue: fake.FieldValue, slack: {}, env: {} }));
  app.use("/platform", platformRoutesMod.createPlatformRouter({ db: fake.db, auth: identity.auth, FieldValue: fake.FieldValue }));
  app.use("/public", publicRoutesMod.createPublicRouter({ db: fake.db, auth: identity.auth, FieldValue: fake.FieldValue, Timestamp: fake.Timestamp, onMemberAction: async () => {} }));

  const host = await startRouter(app);
  t.after(host.close);

  const req = async (method, path, body, uid) => {
    const res = await fetch(host.url + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(uid ? { Authorization: `Bearer uid:${uid}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: res.status === 204 ? null : await res.json() };
  };

  return { ...fake, identity, req };
}

test("role member is blocked from platform staff routes but allowed on /me", async (t) => {
  const host = await setup(t);
  assert.equal((await host.req("GET", "/me", undefined, "mem")).status, 200);
  assert.equal((await host.req("GET", "/me/groups", undefined, "mem")).status, 200);
  assert.equal((await host.req("PUT", "/me/payout", { bankName: "TCB", accountNumber: "190312345678", accountHolder: "MEM ONE" }, "mem")).status, 200);
  assert.equal((await host.req("GET", "/platform/groups", undefined, "mem")).status, 403);
  assert.equal((await host.req("POST", "/platform/groups", { name: "Hack", kind: "sports", sport: "football" }, "mem")).status, 403);
  assert.equal((await host.req("GET", "/platform/accounts", undefined, "mem")).status, 403);
  assert.equal((await host.req("GET", "/platform/settlement/overview", undefined, "mem")).status, 403);
});

test("manager creates member account with random 8-char temp password and enforces first-login change", async (t) => {
  const host = await setup(t);
  const created = await host.req("POST", "/groups/group-a/members/ma-1/create-account", { username: "alice01", displayName: "Alice" }, "mgr");
  assert.equal(created.status, 201);
  assert.equal(created.data.username, "alice01");
  assert.equal(created.data.tempPassword.length, 8);
  assert.doesNotMatch(created.data.tempPassword, /[0O1lI]/);
  // Temp password must never be stored in Firestore
  assert.ok(!JSON.stringify(Object.fromEntries(host.records)).includes(created.data.tempPassword));

  const newUid = created.data.uid;
  assert.equal(host.records.get("members/ma-1").accountUid, newUid);
  assert.equal(host.records.get(`platformAccounts/${newUid}`).mustChangePassword, true);

  // Blocked from business routes until password changed
  assert.equal((await host.req("GET", "/me/groups", undefined, newUid)).status, 403);
  assert.equal((await host.req("GET", "/me/groups", undefined, newUid)).data.error, "PASSWORD_CHANGE_REQUIRED");

  // First password change succeeds and unlocks /me/groups
  assert.equal((await host.req("POST", "/me/first-password", { newPassword: "new-strong-password" }, newUid)).status, 200);
  assert.equal(host.records.get(`platformAccounts/${newUid}`).mustChangePassword, false);
  const myGroups = await host.req("GET", "/me/groups", undefined, newUid);
  assert.equal(myGroups.status, 200);
  assert.equal(myGroups.data.length, 1);
  assert.equal(myGroups.data[0].groupId, "group-a");
  assert.equal(myGroups.data[0].memberId, "ma-1");
  assert.equal(myGroups.data[0].canManage, false);

  // Duplicate username rejected
  const dup = await host.req("POST", "/groups/group-a/members/ma-2/create-account", { username: "alice01" }, "mgr");
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, "USERNAME_EXISTS");
});

test("linking prevents duplicate account in same group but allows same account across groups", async (t) => {
  const host = await setup(t);
  // Link 'mem' to ma-1 (group-a) -> allowed (already linked in group-b)
  assert.equal((await host.req("POST", "/groups/group-a/members/ma-1/link-account", { accountUid: "mem" }, "mgr")).status, 200);
  // Linking 'mem' again to ma-2 in SAME group-a -> blocked 409
  const sameGroup = await host.req("POST", "/groups/group-a/members/ma-2/link-account", { accountUid: "mem" }, "mgr");
  assert.equal(sameGroup.status, 409);
  assert.equal(sameGroup.data.error, "ACCOUNT_ALREADY_LINKED_IN_GROUP");

  // Manager can see both linked groups in /me/groups for 'mem'
  const myGroups = await host.req("GET", "/me/groups", undefined, "mem");
  assert.equal(myGroups.data.length, 2);
});

test("group manager cannot reset owner password, but can reset member password", async (t) => {
  const host = await setup(t);
  // Manager tries to reset owner's member profile password -> 403
  const blocked = await host.req("POST", "/groups/group-a/members/ma-owner/reset-password", undefined, "mgr");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error, "CANNOT_RESET_STAFF_PASSWORD");

  // Owner resets member password in group-b -> 200 & revokes tokens
  const reset = await host.req("POST", "/groups/group-b/members/mb-2/reset-password", undefined, "owner");
  assert.equal(reset.status, 200);
  assert.equal(reset.data.tempPassword.length, 8);
  assert.equal(host.records.get("platformAccounts/mem").mustChangePassword, true);
  assert.ok(host.identity.log.some((entry) => entry.method === "revokeRefreshTokens" && entry.uid === "mem"));
});

test("member can change own username atomically and update own member nickname only", async (t) => {
  const host = await setup(t);
  const changed = await host.req("PATCH", "/me", { username: "mem_new", displayName: "Mem New" }, "mem");
  assert.equal(changed.status, 200);
  assert.equal(changed.data.username, "mem_new");
  assert.equal(host.records.has("usernames/memone"), false);
  assert.equal(host.records.get("usernames/mem_new").uid, "mem");
  assert.equal(host.identity.records.get("mem").email, "mem_new@acct.bunpay.local");

  // Member can edit own linked profile mb-2
  assert.equal((await host.req("PATCH", "/me/members/mb-2", { nickname: "C-Boy" }, "mem")).status, 200);
  assert.equal(host.records.get("members/mb-2").nickname, "C-Boy");
  // Member cannot edit someone else's profile ma-1
  assert.equal((await host.req("PATCH", "/me/members/ma-1", { nickname: "Hack" }, "mem")).status, 403);
});

test("one-time invite supports both create and link modes and blocks reuse", async (t) => {
  const host = await setup(t);
  // 1. Invite for ma-1 -> accept with mode=create
  const inv1 = await host.req("POST", "/groups/group-a/members/ma-1/invite", undefined, "mgr");
  assert.equal(inv1.status, 201);
  const info1 = await host.req("GET", `/invites/${inv1.data.token}`);
  assert.equal(info1.status, 200);
  assert.equal(info1.data.memberName, "Alice");

  const acc1 = await host.req("POST", `/invites/${inv1.data.token}/accept`, {
    mode: "create",
    username: "alice_inv",
    password: "secret-password-99",
  });
  assert.equal(acc1.status, 200);
  assert.equal(acc1.data.username, "alice_inv");
  assert.equal(host.records.get("members/ma-1").accountUid, acc1.data.uid);
  assert.equal(host.records.get(`platformAccounts/${acc1.data.uid}`).mustChangePassword, false);

  // Reuse blocked
  assert.equal((await host.req("GET", `/invites/${inv1.data.token}`)).status, 409);

  // 2. Invite for mb-1 (group-b) -> existing account alice_inv links in 1 click
  const inv2 = await host.req("POST", "/groups/group-b/members/mb-1/invite", undefined, "owner");
  const acc2 = await host.req("POST", `/invites/${inv2.data.token}/accept`, { mode: "link" }, acc1.data.uid);
  assert.equal(acc2.status, 200);
  assert.equal(host.records.get("members/mb-1").accountUid, acc1.data.uid);
});

test("attendance enforces login when requireLoginForActions is on and records proxy actor", async (t) => {
  const host = await setup(t, {
    "groups/group-a": { name: "Group A", kind: "sports", sport: "football", status: "active", ownerUid: "mgr", requireLoginForActions: true },
    "matches/m1": { groupId: "group-a", status: "PENDING" },
    "members/ma-1": { groupId: "group-a", name: "Alice", accountUid: "mem" },
  });

  // Signed-out rejected
  assert.equal((await host.req("POST", "/public/group-a/attendance", { matchId: "m1", memberId: "ma-2", action: "attending" })).status, 401);

  // Logged-in 'mem' checks in ON BEHALF of Bob (ma-2) -> allowed & logged with actorAccountUid
  const ok = await host.req("POST", "/public/group-a/attendance", { matchId: "m1", memberId: "ma-2", action: "attending" }, "mem");
  assert.equal(ok.status, 200);
  const logs = [...host.records.entries()].filter(([k]) => k.startsWith("matches/m1/attendanceLog/"));
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].actorAccountUid, "mem");
  assert.equal(logs[0][1].actorMemberId, "ma-1");
  assert.equal(logs[0][1].isProxyAction, true);
});

test("dual-audit /me/payment-history separates self, paid_for_other, and paid_for_me", async (t) => {
  const host = await setup(t, {
    "members/ma-1": { groupId: "group-a", name: "Alice", accountUid: "mem" },
    "matches/m1": { groupId: "group-a", status: "PUBLISHED", date: "2026-12-20T12:00:00Z" },
    "matches/m1/shares/s-self": { groupId: "group-a", memberId: "ma-1", memberName: "Alice", amount: 50000, status: "PAID", paidAt: "2026-12-20T13:00:00Z", paidByAccountUid: "mem", paidByName: "Alice" },
    "matches/m1/shares/s-other": { groupId: "group-a", memberId: "ma-2", memberName: "Bob", amount: 60000, status: "PAID", paidAt: "2026-12-20T14:00:00Z", paidByAccountUid: "mem", paidByName: "Alice" },
    "matches/m1/shares/s-for-me": { groupId: "group-a", memberId: "ma-1", memberName: "Alice", amount: 70000, status: "PAID", paidAt: "2026-12-20T15:00:00Z", paidByAccountUid: "owner", paidByName: "Owner" },
  });

  const hist = await host.req("GET", "/me/payment-history", undefined, "mem");
  assert.equal(hist.status, 200);
  assert.equal(hist.data.summary.selfTotalVnd, 50000);
  assert.equal(hist.data.summary.paidForOthersTotalVnd, 60000);
  assert.equal(hist.data.summary.paidForMeTotalVnd, 70000);
  assert.equal(hist.data.summary.count, 3);
});

test("shared group join link lets multiple members claim names, hides claimed/inactive, supports link mode, and revokes cleanly", async (t) => {
  const host = await setup(t, {
    "members/ma-inactive": { groupId: "group-a", name: "Inactive Guy", inactive: true },
    "members/ma-opp": { groupId: "group-a", name: "Opponent Team", isOpponent: true },
  });

  // Non-manager cannot create join link
  assert.equal((await host.req("POST", "/groups/group-a/join-link", undefined, "mem")).status, 403);

  // Manager creates 1 shared join link
  const created = await host.req("POST", "/groups/group-a/join-link", undefined, "mgr");
  assert.equal(created.status, 201);
  const token = created.data.token;

  // Public GET shows only unlinked active non-opponent members (ma-1, ma-2)
  const info1 = await host.req("GET", `/join/${token}`);
  assert.equal(info1.status, 200);
  const ids1 = info1.data.unlinkedMembers.map((m) => m.id).sort();
  assert.deepEqual(ids1, ["ma-1", "ma-2"]);

  // Member 1 (Alice) creates a new account via the shared link
  const join1 = await host.req("POST", `/join/${token}/accept`, {
    memberId: "ma-1",
    mode: "create",
    username: "alice_join",
    password: "alice-password-123",
  });
  assert.equal(join1.status, 200);
  assert.equal(host.records.get("members/ma-1").accountUid, join1.data.uid);

  // Link stays active and Alice disappears from unlinked list
  const info2 = await host.req("GET", `/join/${token}`);
  assert.equal(info2.status, 200);
  assert.deepEqual(info2.data.unlinkedMembers.map((m) => m.id), ["ma-2"]);

  // Duplicate claim on ma-1 rejected
  const dupClaim = await host.req("POST", `/join/${token}/accept`, {
    memberId: "ma-1",
    mode: "create",
    username: "hacker01",
    password: "hacker-password-123",
  });
  assert.equal(dupClaim.status, 409);

  // Existing account 'mem' claims ma-2 via mode=link
  const join2 = await host.req("POST", `/join/${token}/accept`, {
    memberId: "ma-2",
    mode: "link",
  }, "mem");
  assert.equal(join2.status, 200);
  assert.equal(host.records.get("members/ma-2").accountUid, "mem");

  // Status reflects 2 uses
  const status = await host.req("GET", "/groups/group-a/join-link", undefined, "mgr");
  assert.equal(status.status, 200);
  assert.equal(status.data.active, true);
  assert.equal(status.data.useCount, 2);

  // Revoke blocks future reads
  assert.equal((await host.req("DELETE", "/groups/group-a/join-link", undefined, "mgr")).status, 200);
  assert.equal((await host.req("GET", `/join/${token}`)).status, 410);
});
