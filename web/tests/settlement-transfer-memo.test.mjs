import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { loadCjs } from "./load-cjs.mjs";
import { loadSource, mountPage } from "./helpers.mjs";
import { startRouter } from "./http-harness.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { createFakeFirestore } from "./fake-firestore.mjs";

const require = createRequire(import.meta.url);
const groups = require("../../server/lib/groups.js");

const { buildTransferMemo, getTransferCode, groupSettlementHistory } = loadSource("../src/lib/settlementMemo.ts").exports;

const day18 = new Date(2026, 11, 18, 19, 0).toISOString();

test("memo for one match has a readable date and the match code", () => {
  assert.equal(buildTransferMemo([{ id: "a1b2c3xyz", date: day18 }]), "HOAN SAN 18T12 MA A1B2C3");
  assert.equal(buildTransferMemo([{ id: "a1b2c3xyz" }]), "HOAN SAN MA A1B2C3");
});

test("memo for several matches has the count and a stable code", () => {
  const matches = [{ id: "m1" }, { id: "m2" }, { id: "m3" }];
  const memo = buildTransferMemo(matches);
  assert.match(memo, /^HOAN SAN 3TRAN MA [A-Z0-9]{6}$/);
  assert.equal(buildTransferMemo([...matches].reverse()), memo);
  assert.notEqual(buildTransferMemo([{ id: "m1" }, { id: "m2" }, { id: "m4" }]), memo);
});

test("memo keeps the full code inside 25 characters", () => {
  for (const count of [2, 10, 100, 500]) {
    const matches = Array.from({ length: count }, (_, i) => ({ id: `match${i}` }));
    const memo = buildTransferMemo(matches);
    assert.ok(memo.length <= 25, memo);
    assert.ok(memo.endsWith(` MA ${getTransferCode(matches.map((m) => m.id))}`), memo);
  }
});

test("history groups matches of one transfer and keeps old rows single", () => {
  const at = "2026-12-24T04:00:00.000Z";
  const combined = { groupId: "g", paidOutAt: at, payoutTransferMemo: "HOAN SAN 2TRAN MA ABC123", payoutTransferTotal: 300, payoutTransferCount: 2 };
  const result = groupSettlementHistory([
    { id: "a", ...combined },
    { id: "b", ...combined },
    { id: "c", groupId: "g", paidOutAt: at },
    { id: "d", groupId: "g", paidOutAt: at },
  ]);
  assert.equal(result.length, 3);
  assert.deepEqual(Array.from(result[0].items, (h) => h.id), ["a", "b"]);
  assert.equal(result[0].code, "ABC123");
  assert.equal(result[0].total, 300);
  assert.equal(result[0].count, 2);
  assert.equal(result[1].memo, null);
});

async function setup(t) {
  const share = (matchId) => ({ matchId, memberId: "club_fronter", amount: 100000, status: "PENDING" });
  const match = { groupId: "club", totalAmount: 400000, paidByMemberId: "club_fronter", status: "PUBLISHED", date: day18 };
  const fake = createFakeFirestore({
    "platformAccounts/owner": { role: "owner", status: "active", email: "admin@test.local", displayName: "Super Admin" },
    "groups/club": { name: "Club", sport: "football", status: "active", ownerUid: "owner" },
    "members/club_fronter": { groupId: "club", name: "Fronter" },
    "matches/m1": { ...match },
    "matches/m1/shares/s1": share("m1"),
    "matches/m2": { ...match },
    "matches/m2/shares/s1": share("m2"),
  });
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
    async request(method, path, body) {
      const res = await fetch(host.url + path, {
        method,
        headers: { Authorization: "Bearer uid:owner", "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    },
  };
}

const settle = (app, extra) => app.request("POST", "/settlement/batch-settle", { groupId: "club", matchIds: ["m1", "m2"], ...extra });
const history = async (app) => (await app.request("GET", "/settlement/history")).data.history;

test("batch settle saves the transfer memo, total and count; history returns them", async (t) => {
  const app = await setup(t);
  const memo = "HOAN SAN 2TRAN MA ABC123";
  const res = await settle(app, { transferMemo: memo, transferTotal: 600000, note: `Đã chuyển khoản VietQR: ${memo}` });
  assert.equal(res.status, 200);
  const rows = await history(app);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.payoutTransferMemo, memo);
    assert.equal(row.payoutTransferTotal, 600000);
    assert.equal(row.payoutTransferCount, 2);
  }
});

test("batch settle without a valid memo saves no transfer data", async (t) => {
  const app = await setup(t);
  await settle(app, { transferMemo: "<script>", transferTotal: -5 });
  for (const row of await history(app)) {
    assert.equal(row.payoutTransferMemo, null);
    assert.equal(row.payoutTransferTotal, null);
    assert.equal(row.payoutTransferCount, null);
  }
});

test("history hides transfer data after a later settle replaced the note", async (t) => {
  const app = await setup(t);
  const memo = "HOAN SAN 2TRAN MA ABC123";
  await settle(app, { transferMemo: memo, transferTotal: 600000, note: `VietQR: ${memo}` });
  await app.db.collection("matches").doc("m1").update({ payoutNote: "Batch settled by Manager" });
  const rows = await history(app);
  assert.equal(rows.find((r) => r.id === "m1").payoutTransferMemo, null);
  assert.equal(rows.find((r) => r.id === "m2").payoutTransferMemo, memo);
});

const bills = () => loadSource("../src/lib/bills.ts").exports;

test("transfer card shows code, memo, total and a partial note; old rows are unchanged", () => {
  const { SettlementTransferCard } = loadSource("../src/components/settlement/SettlementTransferCard.tsx", {
    "@/hooks/use-toast": { toast() {} },
    "@/lib/bills": bills(),
  }).exports;
  const memo = "HOAN SAN 3TRAN MA ABC123";
  const card = JSON.stringify(SettlementTransferCard({
    transfer: { key: "k", memo, code: "ABC123", total: 1012000, count: 3, items: [{}] },
    children: "ROW",
  }));
  for (const text of [memo, "ABC123", "1.012.000", "ROW"]) assert.ok(card.includes(text), `${text} in ${card}`);
  assert.ok(card.includes("trận của lần chuyển khoản này"));
  const old = JSON.stringify(SettlementTransferCard({
    transfer: { key: "k", memo: null, code: null, total: null, count: null, items: [{}] },
    children: "ROW",
  }));
  assert.ok(old.includes("ROW"));
  assert.ok(!old.includes("Nội dung CK"));
});

test("settlement history tab wraps the matches of one transfer in one card", async () => {
  const billsLib = bills();
  const row = { groupId: "g", groupName: "Club", paidOutAt: "2026-12-24T04:00:00.000Z", netPayoutAmount: 100000, grossAmount: 100000, payoutNote: "NOTE-TEXT" };
  const transfer = { payoutTransferMemo: "HOAN SAN 2TRAN MA ABC123", payoutTransferTotal: 200000, payoutTransferCount: 2 };
  const host = mountPage("Groups", {
    loading: false,
    groups: [],
    settlementOpen: true,
    settlementTab: "history",
    settlementData: { isSuperAdmin: true, summary: {}, groups: [], bankLedger: [] },
    settlementHistory: [
      { ...row, ...transfer, id: "a", venueName: "Venue A" },
      { ...row, ...transfer, id: "b", venueName: "Venue B" },
      { ...row, id: "c", venueName: "Venue C", payoutNote: "OLD-NOTE" },
    ],
  }, {
    "@/lib/api": { apiRequest: async () => [] },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    "@/lib/groups": loadSource("../src/lib/groups.ts").exports,
    "@/lib/bills": billsLib,
    "@/components/settlement/matchAnomalies": loadSource("../src/components/settlement/matchAnomalies.ts", { "@/lib/bills": billsLib }).exports,
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  // The card's own prop repeats every row, so only the rendered output is compared.
  const rendered = JSON.stringify(host.render(), (key, value) => (key === "transfer" ? undefined : value));
  assert.equal(rendered.split('"SettlementTransferCard"').length - 1, 2);
  for (const venue of ["Venue A", "Venue B", "Venue C"]) assert.ok(rendered.includes(venue), venue);
  // The memo card replaces the note; rows without a memo keep it.
  assert.ok(!rendered.includes("NOTE-TEXT"));
  assert.ok(rendered.includes("OLD-NOTE"));
});
