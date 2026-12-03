import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCjs } from "./load-cjs.mjs";
import { startRouter } from "./http-harness.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { createFakeFirestore, Timestamp } from "./fake-firestore.mjs";

const recent = Timestamp.fromMillis(Date.now() - 2 * 24 * 60 * 60 * 1000);
const old = Timestamp.fromMillis(Date.now() - 60 * 24 * 60 * 60 * 1000);

async function setup(t, { extra = {}, payos = {}, failLookup = [], noLink = [] } = {}) {
  const fake = createFakeFirestore({
    "platformAccounts/owner": { role: "owner", status: "active" },
    "platformAccounts/user": { role: "user", status: "active" },
    "groups/alpha": { name: "Alpha" }, "groups/beta": { name: "Beta" },
    "groupMembers/alpha_user": { uid: "user", groupId: "alpha", role: "manager" },
    "members/m1": { name: "An" }, "members/m2": { name: "Binh" },
    "matches/x1": { date: "2026-12-01" },
    "matches/x1/shares/s1": { memberId: "m1", amount: 50000, status: "PENDING" },
    "matches/x1/shares/s2": { memberId: "m2", amount: 30000, status: "PENDING" },
    ...extra,
  });
  const lookups = [];
  const recorded = [];
  const { createPayosReconcileRouter } = loadCjs("../../server/lib/payosReconcile.js", { "./auth": loadCjs("../../server/lib/auth.js") });
  const router = createPayosReconcileRouter({
    db: fake.db, auth: createFakeAuth().auth,
    getPayosPaymentRequest: async (code) => {
      lookups.push(code);
      if (failLookup.includes(code)) throw new Error("PayOS down");
      if (noLink.includes(code)) throw Object.assign(new Error("Mã thanh toán không tồn tại"), { code: "101" });
      return payos[code] || { status: "PENDING", amount: 0, amountPaid: 0, transactions: [] };
    },
    recordPayment: async (code) => { recorded.push(code); return { status: 200, body: { success: true, status: "PAID", orderCode: code } }; },
  });
  const host = await startRouter(router); t.after(host.close);
  return { ...fake, lookups, recorded, async request(method, path, uid = "owner") {
    const res = await fetch(host.url + path, { method, headers: { Authorization: `Bearer uid:${uid}` } });
    return { status: res.status, data: await res.json() };
  } };
}

const order = (code, data) => ({ [`paymentRequests/${code}`]: { orderCode: code, totalAmount: 50000, status: "PENDING", createdAt: recent, ...data } });

test("classifies UNRECORDED, UNDERPAID, SHARE_UNPAID and OK", async (t) => {
  const host = await setup(t, {
    extra: {
      ...order(101, { groupId: "alpha", memberId: "m1", sharePaths: ["matches/x1/shares/s1"] }),
      ...order(102, { groupId: "alpha", memberId: "m2", totalAmount: 30000 }),
      ...order(103, { groupId: "beta", memberId: "m2", status: "PAID", sharePaths: ["matches/x1/shares/s2"] }),
      ...order(104, { groupId: "beta", memberId: "m1" }),
      ...order(105, { groupId: "beta", memberId: "m1", createdAt: old }),
    },
    payos: {
      101: { status: "PAID", amount: 50000, amountPaid: 50000, transactions: [{ amount: 50000, reference: "FT1", counterAccountName: "NGUYEN AN" }] },
      102: { status: "UNDERPAID", amount: 30000, amountPaid: 10000, transactions: [] },
    },
  });
  const { status, data } = await host.request("GET", "/reconcile?days=30");
  assert.equal(status, 200);
  const byCode = Object.fromEntries(data.rows.map((r) => [r.orderCode, r]));
  assert.equal(byCode[101].issue, "UNRECORDED");
  assert.equal(byCode[101].memberName, "An");
  assert.equal(byCode[101].groupName, "Alpha");
  assert.deepEqual(byCode[101].matches, [{ id: "x1", date: "2026-12-01" }]);
  assert.equal(byCode[101].transactions[0].counterAccountName, "NGUYEN AN");
  assert.equal(byCode[102].issue, "UNDERPAID");
  assert.equal(byCode[103].issue, "SHARE_UNPAID");
  assert.equal(byCode[104].issue, "OK");
  assert.equal(byCode[105], undefined, "outside the time window");
  assert.ok(!host.lookups.includes(103), "PAID orders are not looked up on PayOS");
});

test("PayOS failure shows PAYOS_ERROR", async (t) => {
  const host = await setup(t, { extra: order(201, { groupId: "alpha", memberId: "m1" }), failLookup: [201] });
  const { data } = await host.request("GET", "/reconcile");
  assert.equal(data.rows[0].issue, "PAYOS_ERROR");
  assert.equal(data.rows[0].payosError, "PayOS down");
});

test("PayOS code 101 (link never created) shows NO_LINK, not an error", async (t) => {
  const host = await setup(t, { extra: order(211, { groupId: "alpha", memberId: "m1" }), noLink: [211] });
  const { data } = await host.request("GET", "/reconcile");
  assert.equal(data.rows[0].issue, "NO_LINK");
  assert.equal(data.rows[0].payosError, null);
});

test("manager sees only managed groups and gets 403 for others", async (t) => {
  const host = await setup(t, { extra: { ...order(301, { groupId: "alpha", memberId: "m1" }), ...order(302, { groupId: "beta", memberId: "m1" }) } });
  const list = await host.request("GET", "/reconcile", "user");
  assert.deepEqual(list.data.rows.map((r) => r.orderCode), [301]);
  assert.equal((await host.request("GET", "/reconcile?groupId=beta", "user")).status, 403);
  assert.equal((await host.request("POST", "/reconcile/302/record", "user")).status, 403);
  assert.deepEqual(host.recorded, []);
});

test("manager without a platform account still has access; strangers are denied", async (t) => {
  const host = await setup(t, { extra: {
    ...order(311, { groupId: "alpha", memberId: "m1" }),
    "groupMembers/alpha_mgr": { uid: "mgr", groupId: "alpha", role: "manager" },
    "groupMembers/alpha_viewer": { uid: "viewer", groupId: "alpha", role: "member" },
    "platformAccounts/off": { role: "owner", status: "disabled" },
  } });
  const list = await host.request("GET", "/reconcile", "mgr");
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.rows.map((r) => r.orderCode), [311]);
  assert.equal((await host.request("GET", "/reconcile", "viewer")).status, 403);
  assert.equal((await host.request("GET", "/reconcile", "off")).status, 403);
  assert.equal((await host.request("POST", "/reconcile/311/record", "viewer")).status, 403);
});

test("memberId filter matches memberId and memberIds", async (t) => {
  const host = await setup(t, { extra: {
    ...order(401, { groupId: "alpha", memberId: "m1" }),
    ...order(402, { groupId: "alpha", memberId: "m2", memberIds: ["m2", "m1"] }),
    ...order(403, { groupId: "alpha", memberId: "m2" }),
  } });
  const { data } = await host.request("GET", "/reconcile?memberId=m1");
  assert.deepEqual(data.rows.map((r) => r.orderCode).sort(), [401, 402]);
});

test("record calls verify; 409 when shares were recalculated", async (t) => {
  const host = await setup(t, { extra: {
    ...order(501, { groupId: "alpha", memberId: "m1", sharePaths: ["matches/x1/shares/s1"] }),
    ...order(502, { groupId: "alpha", memberId: "m1", sharePaths: ["matches/x1/shares/gone"] }),
    ...order(503, { groupId: "alpha", memberId: "m1", status: "PAID" }),
  } });
  const ok = await host.request("POST", "/reconcile/501/record", "user");
  assert.equal(ok.status, 200);
  assert.deepEqual(host.recorded, [501]);
  const changed = await host.request("POST", "/reconcile/502/record");
  assert.equal(changed.status, 409);
  assert.equal(changed.data.error, "SHARES_CHANGED");
  const already = await host.request("POST", "/reconcile/503/record");
  assert.equal(already.data.alreadyPaid, true);
  assert.equal((await host.request("POST", "/reconcile/999/record")).status, 404);
  assert.deepEqual(host.recorded, [501]);
});

test("caps PayOS lookups at 150 and reports truncated", async (t) => {
  const extra = {};
  for (let i = 1; i <= 155; i += 1) Object.assign(extra, order(1000 + i, { groupId: "alpha", memberId: "m1" }));
  const host = await setup(t, { extra });
  const { data } = await host.request("GET", "/reconcile");
  assert.equal(data.truncated, true);
  assert.equal(data.lookedUp, 150);
  assert.equal(host.lookups.length, 150);
  assert.equal(data.rows.length, 150);
});
