import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { loadCjs } from "./load-cjs.mjs";
import { startRouter } from "./http-harness.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { createFakeFirestore, Timestamp } from "./fake-firestore.mjs";

const require = createRequire(import.meta.url);
const groups = require("../../server/lib/groups.js");
const settlement = require("../../server/lib/settlement.js");

const baseRecords = () => ({
  "platformAccounts/owner": { role: "owner", status: "active", email: "admin@test.local", displayName: "Super Admin" },
  "platformAccounts/fronter": { role: "user", status: "active", email: "f@test.local", displayName: "Fronter" },
  "groups/club": { name: "Club", sport: "football", status: "active", ownerUid: "owner" },
  "members/club_fronter": { groupId: "club", name: "Fronter", accountUid: "fronter" },
  "members/club_owner": { groupId: "club", name: "Super Admin", accountUid: "owner", isPlatformOwner: true },
  "members/club_other": { groupId: "club", name: "Other" },
  // Fronted by another person: refund 400k - 100k (unpaid share) = 300k leaves the bank.
  "matches/m-fronter": { groupId: "club", totalAmount: 400000, paidByMemberId: "club_fronter", status: "PUBLISHED", date: new Date().toISOString() },
  "matches/m-fronter/shares/s1": { matchId: "m-fronter", memberId: "club_fronter", amount: 100000, status: "PENDING" },
  // Fronted by the super admin: nothing leaves the bank.
  "matches/m-owner": { groupId: "club", totalAmount: 500000, paidByMemberId: "club_owner", status: "PUBLISHED", date: new Date().toISOString() },
  "matches/m-owner/shares/s1": { matchId: "m-owner", memberId: "club_owner", amount: 100000, status: "PAID", channel: "MANUAL" },
});

async function setup(t, extra = {}) {
  const fake = createFakeFirestore({ ...baseRecords(), ...extra });
  const { createPlatformRouter } = loadCjs("../../server/lib/platformRoutes.js", {
    "./settlement": loadCjs("../../server/lib/settlement.js"),
    "./auth": loadCjs("../../server/lib/auth.js"),
    "./groups": groups,
    "node:crypto": { randomInt: () => 0 },
  });
  const host = await startRouter(createPlatformRouter({ db: fake.db, auth: createFakeAuth().auth, FieldValue: fake.FieldValue }));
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

const ledgerEntries = (records) => [...records.entries()]
  .filter(([path]) => path.startsWith("platformSettings/settlement/ledger/"))
  .map(([, data]) => data);

test("payout resolver: account payout first, then legacy group payout, then null", async () => {
  const fake = createFakeFirestore({
    "platformAccounts/a": { displayName: "A", payout: { bankBin: "970422", accountNumber: "111", accountHolder: "" } },
    "platformAccounts/b": { displayName: "B", payout: { bankBin: "970422" } },
    "groups/g1": { ownerUid: "a" },
    "groups/g1/settings/payout": { bankBin: "970415", accountNumber: "222", accountHolder: "GROUP" },
  });
  const resolve = settlement.createPayoutResolver(fake.db);
  const own = await resolve({ groupId: "g1", payerAccountUid: "a" });
  assert.equal(own.source, "account");
  assert.equal(own.accountNumber, "111");
  assert.equal(own.accountHolder, "A", "falls back to account display name");
  const legacy = await resolve({ groupId: "g1", payerAccountUid: "b" });
  assert.equal(legacy.source, "group", "incomplete account payout falls back to group");
  assert.equal(legacy.accountNumber, "222");
  const manager = await resolve({ groupId: "g1", isManagerPayer: true, groupOwnerUid: "a" });
  assert.equal(manager.source, "account");
  assert.equal(await resolve({ groupId: "nope", payerAccountUid: "zzz" }), null);
});

test("/me/payout stores the refund account on the platform account", async (t) => {
  const host = await setup(t);
  const bad = await host.request("PUT", "/me/payout", { bankBin: "970422", accountNumber: "12 3" }, "fronter");
  assert.equal(bad.status, 400);
  const put = await host.request("PUT", "/me/payout", { bankBin: "970422", bankName: "MB", accountNumber: "0123456", accountHolder: " nguyen van a " }, "fronter");
  assert.equal(put.status, 200);
  assert.equal(host.records.get("platformAccounts/fronter").payout.accountHolder, "NGUYEN VAN A");
  const get = await host.request("GET", "/me/payout", null, "fronter");
  assert.equal(get.data.accountNumber, "0123456");

  const overview = await host.request("GET", "/settlement/overview", null, "owner");
  assert.equal(overview.status, 200);
  const match = overview.data.groups.flatMap((g) => g.pendingMatches).find((m) => m.id === "m-fronter");
  assert.equal(match.payoutRecipient?.accountNumber, "0123456");
  assert.equal(match.payoutRecipient?.source, "account");
});

test("bank balance: manual set writes a ledger entry and rejects stale previousBalance", async (t) => {
  const host = await setup(t, { "platformSettings/settlement": { actualBankBalance: 1000000 } });
  const stale = await host.request("POST", "/settlement/bank-balance", { balance: 5, previousBalance: 999 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error, "BALANCE_CHANGED");
  assert.equal(stale.data.actualBankBalance, 1000000);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 1000000);

  const ok = await host.request("POST", "/settlement/bank-balance", { balance: 1200000, previousBalance: 1000000 });
  assert.equal(ok.status, 200);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 1200000);
  const [entry] = ledgerEntries(host.records);
  assert.equal(entry.type, "set");
  assert.equal(entry.delta, 200000);
});

test("batch-settle deducts only refunds to other people, once, with the overview net", async (t) => {
  const host = await setup(t, { "platformSettings/settlement": { actualBankBalance: 1000000 } });
  const overview = await host.request("GET", "/settlement/overview", null, "owner");
  const pending = overview.data.groups.flatMap((g) => g.pendingMatches);
  const fronterNet = pending.find((m) => m.id === "m-fronter").netPayoutAmount;
  assert.equal(fronterNet, 300000);

  const res = await host.request("POST", "/settlement/batch-settle", { groupId: "club", matchIds: ["m-fronter", "m-owner"] });
  assert.equal(res.status, 200);
  assert.equal(res.data.bankOutAmount, fronterNet);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 1000000 - fronterNet);
  assert.equal(host.records.get("matches/m-fronter").bankLedgerOutAmount, fronterNet);
  assert.equal(host.records.get("matches/m-owner").payoutNetAmount, 0, "super admin fronted: nothing to refund");
  assert.equal(host.records.get("matches/m-owner").bankLedgerOutAmount, undefined);
  const outs = ledgerEntries(host.records).filter((e) => e.type === "out");
  assert.equal(outs.length, 1);
  assert.deepEqual([...outs[0].matchIds], ["m-fronter"]);

  // Settling again must not deduct twice.
  const again = await host.request("POST", "/settlement/batch-settle", { groupId: "club", matchIds: ["m-fronter"] });
  assert.equal(again.status, 200);
  assert.equal(host.records.get("platformSettings/settlement").actualBankBalance, 1000000 - fronterNet);
});

test("batch-settle does not track the bank when no balance was entered", async (t) => {
  const host = await setup(t);
  const res = await host.request("POST", "/settlement/batch-settle", { groupId: "club", matchIds: ["m-fronter"] });
  assert.equal(res.status, 200);
  assert.equal(res.data.bankOutAmount, 0);
  assert.equal(host.records.has("platformSettings/settlement"), false);
  assert.equal(ledgerEntries(host.records).length, 0);
});

test("applyBankDelta is a no-op without an anchor and increments with one", async () => {
  const fake = createFakeFirestore({ "platformSettings/settlement": { actualBankBalance: 100 } });
  const anchorSnap = await settlement.settlementRef(fake.db).get();
  const batch = fake.db.batch();
  assert.equal(settlement.applyBankDelta({ writer: batch, db: fake.db, FieldValue: fake.FieldValue, anchorSnap, ledgerId: "payos_1", entry: { type: "in", amount: 50 } }), true);
  await batch.commit();
  assert.equal(fake.records.get("platformSettings/settlement").actualBankBalance, 150);
  assert.equal(fake.records.get("platformSettings/settlement/ledger/payos_1").balanceBefore, 100);

  const empty = createFakeFirestore({});
  const none = await settlement.settlementRef(empty.db).get();
  assert.equal(settlement.applyBankDelta({ writer: empty.db.batch(), db: empty.db, FieldValue: empty.FieldValue, anchorSnap: none, entry: { type: "in", amount: 50 } }), false);
});

test("public manifest uses the group start_url and never fails", async (t) => {
  const fake = createFakeFirestore({ "groups/club": { name: "Sân Bóng Club", status: "active", sport: "football" } });
  const { createPublicRouter } = loadCjs("../../server/lib/publicRoutes.js", { "./groups": groups });
  const host = await startRouter(createPublicRouter({ db: fake.db, FieldValue: fake.FieldValue, Timestamp }));
  t.after(host.close);
  const res = await fetch(`${host.url}/club/manifest.webmanifest`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/manifest\+json/);
  const manifest = await res.json();
  assert.equal(manifest.start_url, "/g/club/public");
  assert.equal(manifest.id, "/g/club/public");
  assert.equal(manifest.name, "Sân Bóng Club");
  assert.ok(manifest.icons.every((icon) => icon.src.startsWith("/")));

  const missing = await (await fetch(`${host.url}/unknown-group/manifest.webmanifest`)).json();
  assert.equal(missing.start_url, "/g/unknown-group/public");
  assert.equal(missing.name, "Bún Pay");
});
