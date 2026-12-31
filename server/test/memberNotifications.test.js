const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const { createTelegramClient } = require("../lib/telegram");
const { createTelegramConnections } = require("../lib/telegramConnections");
const { createMemberNotifier } = require("../lib/memberNotifier");
const { createMemberNotifyRouter } = require("../lib/memberNotifyRoutes");
const { checkAndRunScheduledMatches } = require("../lib/scheduledMatches");

const hash = (value) => createHash("sha256").update(value).digest("hex");

// Minimal in-memory Firestore mock supporting doc/collection/where/runTransaction/batch.
function createFakeDb(seed = {}) {
  const store = new Map();
  for (const [path, data] of Object.entries(seed)) {
    store.set(path, structuredClone(data));
  }

  const clone = (val) => (val === undefined ? undefined : structuredClone(val));

  function applyPatch(target, patch, merge = false) {
    const base = merge ? clone(target || {}) : {};
    for (const [key, value] of Object.entries(patch || {})) {
      if (key.includes(".")) {
        const parts = key.split(".");
        let cursor = base;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cursor[parts[i]] || typeof cursor[parts[i]] !== "object") {
            cursor[parts[i]] = {};
          }
          cursor = cursor[parts[i]];
        }
        cursor[parts[parts.length - 1]] = clone(value);
      } else {
        base[key] = clone(value);
      }
    }
    return base;
  }

  function makeSnap(path) {
    const exists = store.has(path);
    const data = exists ? clone(store.get(path)) : undefined;
    const ref = makeDocRef(path);
    return {
      id: path.split("/").pop(),
      ref,
      exists,
      data: () => clone(data),
    };
  }

  function makeDocRef(path) {
    return {
      id: path.split("/").pop(),
      path,
      collection: (sub) => makeCollectionRef(`${path}/${sub}`),
      get: async () => makeSnap(path),
      set: async (data, opts = {}) => {
        store.set(path, applyPatch(store.get(path), data, Boolean(opts.merge)));
      },
      update: async (patch) => {
        if (!store.has(path)) throw new Error(`DOC_NOT_FOUND:${path}`);
        store.set(path, applyPatch(store.get(path), patch, true));
      },
      delete: async () => {
        store.delete(path);
      },
    };
  }

  function makeCollectionRef(colPath, filters = []) {
    const matches = (data) => filters.every(([field, op, value]) => op === "==" && data?.[field] === value);
    return {
      doc: (id = `auto_${store.size + 1}`) => makeDocRef(`${colPath}/${id}`),
      where: (field, op, value) => makeCollectionRef(colPath, [...filters, [field, op, value]]),
      get: async () => {
        const docs = [];
        const prefix = `${colPath}/`;
        for (const [key, value] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes("/")) continue;
          if (matches(value)) docs.push(makeSnap(key));
        }
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  }

  const FieldValue = {
    serverTimestamp: () => ({ seconds: 1700000000 }),
  };

  const db = {
    _store: store,
    doc: (path) => makeDocRef(path),
    collection: (path) => makeCollectionRef(path),
    collectionGroup: (groupName, filters = []) => {
      const makeCg = (activeFilters) => ({
        where: (field, op, value) => makeCg([...activeFilters, [field, op, value]]),
        get: async () => {
          const docs = [];
          for (const [key, value] of store.entries()) {
            const parts = key.split("/");
            if (parts.length < 2 || parts[parts.length - 2] !== groupName) continue;
            if (activeFilters.every(([field, op, expected]) => op === "==" && value?.[field] === expected)) {
              const snap = makeSnap(key);
              const parentCol = parts.slice(0, -1).join("/");
              const parentDoc = parts.slice(0, -2).join("/");
              snap.ref.parent = { id: groupName, path: parentCol, parent: makeDocRef(parentDoc) };
              docs.push(snap);
            }
          }
          return { docs, empty: docs.length === 0, size: docs.length };
        },
      });
      return makeCg(filters);
    },
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, opts) => ops.push(() => ref.set(data, opts)),
        update: (ref, patch) => ops.push(() => ref.update(patch)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
    runTransaction: async (fn) => {
      const writes = [];
      const tx = {
        get: async (ref) => makeSnap(ref.path),
        getAll: async (...refs) => refs.map((r) => makeSnap(r.path)),
        set: (ref, data, opts) => writes.push(() => ref.set(data, opts)),
        update: (ref, patch) => writes.push(() => ref.update(patch)),
        delete: (ref) => writes.push(() => ref.delete()),
      };
      const result = await fn(tx);
      for (const write of writes) await write();
      return result;
    },
  };

  return { db, FieldValue, store };
}

function invokeRouter(router, { method, url, body, headers = {} }) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      body,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      get: (name) => req.headers[name.toLowerCase()],
      params: {},
      query: {},
    };
    const res = {
      statusCode: 200,
      payload: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.payload = data;
        resolve({ status: this.statusCode, body: data });
        return this;
      },
    };
    router.handle(req, res, () => resolve({ status: 404, body: { error: "ROUTE_NOT_FOUND" } }));
  });
}

test("telegram.send() rejects positive IDs; sendDirect() accepts positive and rejects negative/zero", async () => {
  const calls = [];
  const client = createTelegramClient({
    token: "12345:test_token",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 99 } }),
      };
    },
  });

  // Group send() must reject positive DM IDs.
  assert.equal((await client.send({ chatId: "123456", text: "hi" })).ok, false);
  assert.equal((await client.send({ chatId: "-100123456", text: "group ok" })).ok, true);

  // DM sendDirect() must accept positive and reject negative / zero / invalid IDs.
  assert.equal((await client.sendDirect({ chatId: "-100123456", text: "nope" })).ok, false);
  assert.equal((await client.sendDirect({ chatId: "0", text: "nope" })).ok, false);
  assert.equal((await client.sendDirect({ chatId: "abc", text: "nope" })).ok, false);
  assert.equal((await client.sendDirect({ chatId: "123456789", text: "dm ok" })).ok, true);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.chat_id, "-100123456");
  assert.equal(calls[1].body.chat_id, "123456789");
});

test("private /start mem_<token>: happy path, replay, expired, already linked, and /stop", async () => {
  const nowMs = 1_700_000_000_000;
  const token1 = "abcdefghijklmnopqrstuvwxyz123456";
  const token2 = "zyxwvutsrqponmlkjihgfedcba654321";
  const tokenExpired = "expiredtoken12345678901234567890";

  const { db, FieldValue, store } = createFakeDb({
    "groups/team-a": { status: "active", kind: "sports", sport: "football", name: "Team A" },
    "groups/team-b": { status: "active", kind: "sports", sport: "badminton", name: "Team B" },
    "members/m1": { groupId: "team-a", name: "Nguyen Van A" },
    "members/m2": { groupId: "team-b", name: "Nguyen Van A" },
    [`memberNotificationLinks/${hash(token1)}`]: {
      groupId: "team-a",
      memberId: "m1",
      channel: "telegram",
      state: "waiting",
      expiresAt: nowMs + 60_000,
    },
    [`memberNotificationLinks/${hash(token2)}`]: {
      groupId: "team-a",
      memberId: "m1",
      channel: "telegram",
      state: "waiting",
      expiresAt: nowMs + 60_000,
    },
    [`memberNotificationLinks/${hash(tokenExpired)}`]: {
      groupId: "team-a",
      memberId: "m1",
      channel: "telegram",
      state: "waiting",
      expiresAt: nowMs - 1000,
    },
  });

  const sentDms = [];
  const fakeClient = {
    configured: true,
    call: async (method) => {
      if (method === "getMe") return { ok: true, result: { id: 1, username: "bunpay_bot" } };
      throw new Error(`unexpected ${method}`);
    },
    sendDirect: async ({ chatId, text }) => {
      sentDms.push({ chatId, text });
      return { ok: true, messageId: sentDms.length };
    },
  };

  const service = createTelegramConnections({ db, FieldValue, client: fakeClient, now: () => new Date(nowMs) });

  // Expired token ignored.
  const expiredRes = await service.receive({
    update_id: 1,
    message: { chat: { id: 111, type: "private" }, from: { id: 111, is_bot: false }, text: `/start mem_${tokenExpired}` },
  });
  assert.deepEqual(expiredRes, { ignored: true });

  // Happy path link.
  const okRes = await service.receive({
    update_id: 2,
    message: { chat: { id: 111, type: "private" }, from: { id: 111, is_bot: false }, text: `/start mem_${token1}` },
  });
  assert.equal(okRes.ok, true);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "111");
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.enabled, true);
  assert.equal(store.get("memberNotificationLinks/" + hash(token1)).state, "linked");
  assert.deepEqual(store.get("memberNotificationChats/telegram_111").members.team_a_m1, undefined);
  assert.deepEqual(store.get("memberNotificationChats/telegram_111").members["team-a_m1"], { groupId: "team-a", memberId: "m1" });
  assert.equal(sentDms.length, 1);

  // Replay of same update_id or used token is ignored.
  const replayRes = await service.receive({
    update_id: 2,
    message: { chat: { id: 222, type: "private" }, from: { id: 222, is_bot: false }, text: `/start mem_${token1}` },
  });
  assert.deepEqual(replayRes, { ignored: true });
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "111");

  // Spoofing attempt with a second valid token for already-linked member is blocked.
  const spoofRes = await service.receive({
    update_id: 3,
    message: { chat: { id: 222, type: "private" }, from: { id: 222, is_bot: false }, text: `/start mem_${token2}` },
  });
  assert.equal(spoofRes.ok, false);
  assert.equal(spoofRes.error, "ALREADY_LINKED");
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "111");

  // Link same chatId to a second sports group, then verify /stop unlinks both.
  const tokenGroupB = "groupbtoken123456789012345678901";
  store.set(`memberNotificationLinks/${hash(tokenGroupB)}`, {
    groupId: "team-b",
    memberId: "m2",
    channel: "telegram",
    state: "waiting",
    expiresAt: nowMs + 60_000,
  });
  const okGroupB = await service.receive({
    update_id: 4,
    message: { chat: { id: 111, type: "private" }, from: { id: 111, is_bot: false }, text: `/start mem_${tokenGroupB}` },
  });
  assert.equal(okGroupB.ok, true);

  const stopRes = await service.receive({
    update_id: 5,
    message: { chat: { id: 111, type: "private" }, from: { id: 111, is_bot: false }, text: "/stop" },
  });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.unlinked, 2);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, null);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.enabled, false);
  assert.equal(store.get("memberNotificationSubs/team-b_m2").telegram.chatId, null);
  assert.equal(store.has("memberNotificationChats/telegram_111"), false);
});

test("memberNotifier: 403 auto-disable, debt isolation, and reminder exclusion", async () => {
  const { db, FieldValue, store } = createFakeDb({
    "groups/team-a": { status: "active", kind: "sports", sport: "football", name: "FC Test" },
    "groups/bills-1": { status: "active", kind: "shared_bills", name: "Netflix" },
    "memberNotificationSubs/team-a_m1": {
      groupId: "team-a",
      memberId: "m1",
      events: { debt: true, match: true },
      telegram: { chatId: "101", enabled: true, lastError: null },
    },
    "memberNotificationSubs/team-a_m2": {
      groupId: "team-a",
      memberId: "m2",
      events: { debt: true, match: true },
      telegram: { chatId: "102", enabled: true, lastError: null },
    },
    "memberNotificationSubs/team-a_m3": {
      groupId: "team-a",
      memberId: "m3",
      events: { debt: true, match: true },
      telegram: { chatId: "103", enabled: true, lastError: null },
    },
    "memberNotificationSubs/bills-1_b1": {
      groupId: "bills-1",
      memberId: "b1",
      events: { debt: true, match: true },
      telegram: { chatId: "201", enabled: true, lastError: null },
    },
  });

  const sent = [];
  const fakeTelegram = {
    configured: true,
    sendDirect: async ({ chatId, text }) => {
      if (chatId === "103") return { ok: false, error: "BOT_ACCESS_DENIED", retryable: false };
      sent.push({ chatId, text });
      return { ok: true, messageId: sent.length };
    },
  };

  const notifier = createMemberNotifier({
    db,
    FieldValue,
    telegramClient: fakeTelegram,
    webBaseUrl: "https://example.app/public",
  });

  // Match reminder excludes m1 (already responded), delivers to m2, auto-disables m3 on 403.
  const remRes = await notifier.sendMatchReminder({
    groupId: "team-a",
    match: { date: new Date("2026-12-30T12:00:00Z"), venueName: "Stadium X" },
    excludedMemberIds: new Set(["m1"]),
    daysUntil: 1,
    attendingCount: 5,
  });
  assert.equal(remRes.sent, 1);
  assert.equal(remRes.disabled, 1);
  assert.deepEqual(sent.map((m) => m.chatId), ["102"]);
  assert.match(sent[0].text, /^⏰ \[NHẮC ĐIỂM DANH\] • FC Test/m);
  assert.match(sent[0].text, /https:\/\/example\.app\/g\/team-a\/public\/attendance/);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.enabled, false);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.lastError, "BOT_ACCESS_DENIED");

  // Debt reminder sends ONLY m1's own items and never includes m2's items.
  sent.length = 0;
  await notifier.sendMemberDebt({
    groupId: "team-a",
    memberId: "m1",
    memberName: "Alice",
    items: [{ dateLabel: "Match 10/12", amount: 75000 }],
    total: 75000,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "101");
  assert.match(sent[0].text, /^💸 \[NHẮC NỢ\] • FC Test/m);
  assert.match(sent[0].text, /75\.000 VND/);
  assert.match(sent[0].text, /https:\/\/example\.app\/g\/team-a\/public\/pay/);
  assert.doesNotMatch(sent[0].text, /Bob|99\.000/);

  // Shared bills groups are skipped.
  sent.length = 0;
  const skipRes = await notifier.sendMatchOpened({
    groupId: "bills-1",
    match: { date: new Date("2026-12-30T12:00:00Z") },
  });
  assert.equal(skipRes.skipped, true);
  assert.equal(sent.length, 0);

  // Zero-debt anti-spam: sendMemberDebt and sendMemberMatchBill skip when amount/total <= 0.
  const zeroDebtRes = await notifier.sendMemberDebt({
    groupId: "team-a",
    memberId: "m1",
    memberName: "Alice",
    items: [{ dateLabel: "Match 10/12", amount: 0 }],
    total: 0,
  });
  assert.equal(zeroDebtRes.skipped, true);
  assert.equal(sent.length, 0);

  const zeroBillRes = await notifier.sendMemberMatchBill({
    groupId: "team-a",
    memberId: "m1",
    memberName: "Alice",
    match: { date: new Date("2026-12-30T12:00:00Z") },
    amount: 0,
  });
  assert.equal(zeroBillRes.skipped, true);
  assert.equal(sent.length, 0);

  // Personal match-published bill sends ONLY that member's own amount + pay link.
  const billRes = await notifier.sendMemberMatchBill({
    groupId: "team-a",
    memberId: "m1",
    memberName: "Alice",
    match: { date: new Date("2026-12-30T12:00:00Z"), venueName: "Stadium X" },
    amount: 90000,
    paidByName: "Coach",
  });
  assert.equal(billRes.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "101");
  assert.match(sent[0].text, /^🧾 \[BILL TRẬN MỚI\] • FC Test/m);
  assert.match(sent[0].text, /90\.000 VND/);
  assert.match(sent[0].text, /Stadium X/);
  assert.match(sent[0].text, /Coach/);
  assert.match(sent[0].text, /https:\/\/example\.app\/g\/team-a\/public\/pay/);
  assert.doesNotMatch(sent[0].text, /Bob|75\.000/);

  // Match opened & cancelled have distinct clear headers.
  sent.length = 0;
  await notifier.sendMatchOpened({ groupId: "team-a", match: { date: new Date("2026-12-30T12:00:00Z") } });
  assert.match(sent[0].text, /^🟢 \[MỞ ĐIỂM DANH\] • FC Test/m);

  sent.length = 0;
  await notifier.sendMatchCancelled({ groupId: "team-a", match: { date: new Date("2026-12-30T12:00:00Z") }, reason: "Rain" });
  assert.match(sent[0].text, /^🔴 \[HỦY TRẬN\] • FC Test/m);
  assert.match(sent[0].text, /Rain/);

  // Personal match-published bill auto-disables on 403 without throwing.
  store.set("memberNotificationSubs/team-a_m3", {
    groupId: "team-a",
    memberId: "m3",
    events: { debt: true, match: true },
    telegram: { chatId: "103", enabled: true, lastError: null },
  });
  const billDeniedRes = await notifier.sendMemberMatchBill({
    groupId: "team-a",
    memberId: "m3",
    memberName: "Charlie",
    match: { date: new Date("2026-12-30T12:00:00Z") },
    amount: 80000,
  });
  assert.equal(billDeniedRes.disabled, 1);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.enabled, false);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.lastError, "BOT_ACCESS_DENIED");
});

test("memberNotifyRoutes: 409 ALREADY_LINKED, hides chatId, and manager unlink resets reverse index", async () => {
  const { db, FieldValue, store } = createFakeDb({
    "groups/team-a": { status: "active", kind: "sports", sport: "football", ownerUid: "owner1" },
    "platformAccounts/owner1": { role: "owner", status: "active" },
    "members/m1": { groupId: "team-a", name: "Alice" },
    "members/m2": { groupId: "team-a", name: "Bob" },
    "memberNotificationSubs/team-a_m1": {
      groupId: "team-a",
      memberId: "m1",
      events: { debt: true, match: true },
      telegram: { chatId: "555666", enabled: true, linkedAt: { seconds: 1700000000 }, lastError: null },
    },
    "memberNotificationChats/telegram_555666": {
      channel: "telegram",
      chatId: "555666",
      members: { "team-a_m1": { groupId: "team-a", memberId: "m1" } },
    },
  });

  const router = createMemberNotifyRouter({
    db,
    FieldValue,
    auth: { verifyIdToken: async (token) => ({ uid: token, email: `${token}@test.local` }) },
    env: { TELEGRAM_BOT_TOKEN: "123:abc" },
    clientFactory: () => ({
      configured: true,
      call: async () => ({ ok: true, result: { username: "bunpay_bot" } }),
    }),
  });

  // Public GET never exposes chatId.
  const statusRes = await invokeRouter(router, { method: "GET", url: "/public/team-a/notifications/m1" });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.channels.telegram.linked, true);
  assert.equal(statusRes.body.channels.telegram.enabled, true);
  assert.equal("chatId" in statusRes.body.channels.telegram, false);

  // Public POST for already-linked member returns 409 ALREADY_LINKED.
  const blockedRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberId: "m1", channel: "telegram" },
  });
  assert.equal(blockedRes.status, 409);
  assert.equal(blockedRes.body.error, "ALREADY_LINKED");

  // Public POST for unlinked member returns deep link with 10 min TTL.
  const linkRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberId: "m2", channel: "telegram" },
  });
  assert.equal(linkRes.status, 200);
  assert.match(linkRes.body.url, /^https:\/\/t\.me\/bunpay_bot\?start=mem_[A-Za-z0-9_-]+$/);
  assert.equal(typeof linkRes.body.expiresAt, "number");

  // Manager list hides chatId.
  const listRes = await invokeRouter(router, {
    method: "GET",
    url: "/groups/team-a/member-notifications",
    headers: { Authorization: "Bearer owner1" },
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.items.length, 1);
  assert.equal("chatId" in listRes.body.items[0].channels.telegram, false);

  // Manager DELETE unlinks and cleans up reverse index.
  const delRes = await invokeRouter(router, {
    method: "DELETE",
    url: "/groups/team-a/members/m1/notifications/telegram",
    headers: { Authorization: "Bearer owner1" },
  });
  assert.equal(delRes.status, 200);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, null);
  assert.equal(store.has("memberNotificationChats/telegram_555666"), false);

  // After manager unlink, member can generate a new link again.
  const relinkRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberId: "m1", channel: "telegram" },
  });
  assert.equal(relinkRes.status, 200);
  assert.match(relinkRes.body.url, /^https:\/\/t\.me\/bunpay_bot\?start=mem_/);
});

test("scheduledMatches triggers memberNotifier.sendMatchOpened after auto-creating match", async () => {
  const vnNow = new Date("2026-12-29T03:00:00Z"); // 10:00 ICT Tuesday (dayOfWeek = 2)
  const { db, FieldValue } = createFakeDb({
    "groups/team-a": { status: "active", kind: "sports", sport: "football", name: "FC Auto" },
    "groups/team-a/settings/schedule": {
      enabled: true,
      dayOfWeek: 2,
      createHour: 9,
      matchDayOfWeek: 4,
      matchTime: "19:00",
    },
  });

  const opened = [];
  const results = await checkAndRunScheduledMatches({
    db,
    FieldValue,
    now: vnNow,
    memberNotifier: {
      sendMatchOpened: async (payload) => {
        opened.push(payload);
      },
    },
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].success, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].groupId, "team-a");
  assert.equal(opened[0].matchId, results[0].matchId);
});

test("multi-member link route & notifications-summary endpoint", async () => {
  const seed = {
    "groups/team-a": { status: "active", kind: "sports", sport: "football", ownerUid: "owner1" },
    "memberNotificationSubs/team-a_m1": {
      groupId: "team-a",
      memberId: "m1",
      events: { debt: true, match: true },
      telegram: { chatId: "999", enabled: true, lastError: null },
    },
  };
  for (let i = 1; i <= 22; i++) {
    seed[`members/m${i}`] = { groupId: "team-a", name: `Player ${i}` };
  }
  const { db, FieldValue, store } = createFakeDb(seed);
  const router = createMemberNotifyRouter({
    db,
    FieldValue,
    auth: { verifyIdToken: async (token) => ({ uid: token }) },
    env: { TELEGRAM_BOT_TOKEN: "123:abc" },
    clientFactory: () => ({
      configured: true,
      call: async () => ({ ok: true, result: { username: "bunpay_bot" } }),
    }),
  });

  // Summary endpoint hides chatId and linkedAt.
  const sumRes = await invokeRouter(router, { method: "GET", url: "/public/team-a/notifications-summary" });
  assert.equal(sumRes.status, 200);
  assert.deepEqual(sumRes.body.items, [{ memberId: "m1", linked: true, enabled: true }]);
  assert.equal("chatId" in sumRes.body.items[0], false);

  // Batch with an already-linked member returns 409 + alreadyLinkedMemberIds.
  const conflictRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberIds: ["m1", "m2", "m3"], channel: "telegram" },
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.body.error, "ALREADY_LINKED");
  assert.deepEqual(conflictRes.body.alreadyLinkedMemberIds, ["m1"]);

  // Exceeding MAX_MEMBERS_PER_LINK (20) is rejected.
  const tooManyRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberIds: Array.from({ length: 21 }, (_, idx) => `m${idx + 2}`), channel: "telegram" },
  });
  assert.equal(tooManyRes.status, 400);
  assert.equal(tooManyRes.body.error, "TOO_MANY_MEMBERS");

  // Deduplicates IDs and stores memberIds array.
  const okRes = await invokeRouter(router, {
    method: "POST",
    url: "/public/team-a/notifications/link",
    body: { memberIds: ["m2", "m3", "m2"], channel: "telegram" },
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.body.memberIds, ["m2", "m3"]);
  assert.match(okRes.body.url, /^https:\/\/t\.me\/bunpay_bot\?start=mem_[A-Za-z0-9_-]+$/);
  const token = okRes.body.url.split("mem_")[1];
  assert.deepEqual(store.get(`memberNotificationLinks/${hash(token)}`).memberIds, ["m2", "m3"]);
});

test("multi-member /start mem_<token>, partial conflict, and Telegram commands", async () => {
  const nowMs = 1_700_000_000_000;
  const tokenBatch = "batchtoken1234567890123456789012";
  const tokenPartial = "partialtok1234567890123456789012";

  const { db, FieldValue, store } = createFakeDb({
    "groups/team-a": { status: "active", kind: "sports", sport: "football", name: "FC Batch" },
    "members/m1": { groupId: "team-a", name: "An" },
    "members/m2": { groupId: "team-a", name: "Binh" },
    "members/m3": { groupId: "team-a", name: "Cuong" },
    "matches/match-pub": {
      groupId: "team-a",
      status: "PUBLISHED",
      date: new Date("2026-12-20T12:00:00Z"),
    },
    "matches/match-pub/shares/m1": {
      groupId: "team-a",
      matchId: "match-pub",
      memberId: "m1",
      status: "PENDING",
      amount: 60000,
    },
    "matches/match-pub/shares/m2": {
      groupId: "team-a",
      matchId: "match-pub",
      memberId: "m2",
      status: "PENDING",
      amount: 45000,
    },
    "matches/match-open": {
      groupId: "team-a",
      status: "PENDING",
      date: new Date("2026-12-31T12:00:00Z"),
      venueName: "San 7",
    },
    "matches/match-open/attendance/m1": { memberId: "m1", memberName: "An" },
    [`memberNotificationLinks/${hash(tokenBatch)}`]: {
      groupId: "team-a",
      memberId: "m1",
      memberIds: ["m1", "m2"],
      channel: "telegram",
      state: "waiting",
      expiresAt: nowMs + 60_000,
    },
    [`memberNotificationLinks/${hash(tokenPartial)}`]: {
      groupId: "team-a",
      memberId: "m2",
      memberIds: ["m2", "m3"],
      channel: "telegram",
      state: "waiting",
      expiresAt: nowMs + 60_000,
    },
  });

  const sentDms = [];
  const fakeClient = {
    configured: true,
    call: async (method) => {
      if (method === "getMe") return { ok: true, result: { id: 1, username: "bunpay_bot" } };
      throw new Error(`unexpected ${method}`);
    },
    sendDirect: async ({ chatId, text }) => {
      sentDms.push({ chatId, text });
      return { ok: true, messageId: sentDms.length };
    },
  };

  const service = createTelegramConnections({
    db,
    FieldValue,
    client: fakeClient,
    now: () => new Date(nowMs),
    webBaseUrl: "https://example.app/public",
  });

  const sendCmd = (updateId, text, chatId = 777) =>
    service.receive({
      update_id: updateId,
      message: { chat: { id: chatId, type: "private" }, from: { id: chatId, is_bot: false }, text },
    });

  // 1. Link m1 + m2 in one tap.
  const linkRes = await sendCmd(10, `/start mem_${tokenBatch}`);
  assert.equal(linkRes.ok, true);
  assert.deepEqual(linkRes.linkedNames, ["An", "Binh"]);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "777");
  assert.equal(store.get("memberNotificationSubs/team-a_m2").telegram.chatId, "777");
  assert.match(sentDms.at(-1).text, /2 thành viên/);

  // 2. Partial conflict: m2 already linked, m3 gets linked and warning mentions Binh.
  const partialRes = await sendCmd(11, `/start mem_${tokenPartial}`);
  assert.equal(partialRes.ok, true);
  assert.deepEqual(partialRes.linkedNames, ["Cuong"]);
  assert.deepEqual(partialRes.alreadyLinkedNames, ["Binh"]);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.chatId, "777");
  assert.match(sentDms.at(-1).text, /Bỏ qua.*Binh/);

  // 3. /list returns numbered list of 3 members.
  const listRes = await sendCmd(12, "/list");
  assert.equal(listRes.ok, true);
  assert.equal(listRes.count, 3);
  assert.match(sentDms.at(-1).text, /1\. An.*2\. Binh.*3\. Cuong/s);

  // 4. /debt sums unpaid shares for all linked members.
  const debtRes = await sendCmd(13, "/debt");
  assert.equal(debtRes.ok, true);
  assert.equal(debtRes.total, 105000);
  assert.match(sentDms.at(-1).text, /An.*60\.000 VND/s);
  assert.match(sentDms.at(-1).text, /Binh.*45\.000 VND/s);
  assert.match(sentDms.at(-1).text, /Cuong.*Không còn nợ/);
  assert.match(sentDms.at(-1).text, /105\.000 VND/);

  // 5. /matches shows open match and per-member attendance state.
  const matchesRes = await sendCmd(14, "/matches");
  assert.equal(matchesRes.ok, true);
  assert.match(sentDms.at(-1).text, /San 7/);
  assert.match(sentDms.at(-1).text, /An: ✅ Đã điểm danh/);
  assert.match(sentDms.at(-1).text, /Binh: ⏳ Chưa điểm danh/);

  // 6. /pause and /resume toggle enabled without unlinking.
  const pauseRes = await sendCmd(15, "/pause");
  assert.equal(pauseRes.updated, 3);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.enabled, false);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "777");

  const resumeRes = await sendCmd(16, "/resume");
  assert.equal(resumeRes.updated, 3);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.enabled, true);

  // 7. /stop 2 unlinks only Binh, leaving An and Cuong.
  const stopOneRes = await sendCmd(17, "/stop 2");
  assert.equal(stopOneRes.removedName, "Binh");
  assert.equal(stopOneRes.remaining, 2);
  assert.equal(store.get("memberNotificationSubs/team-a_m2").telegram.chatId, null);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, "777");
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.chatId, "777");

  // 8. /help prints commands and /info prints schedule table.
  const helpRes = await sendCmd(18, "/help");
  assert.equal(helpRes.ok, true);
  assert.match(sentDms.at(-1).text, /\/debt/);
  assert.match(sentDms.at(-1).text, /\/matches/);
  assert.match(sentDms.at(-1).text, /\/info/);

  const infoRes = await sendCmd(20, "/info");
  assert.equal(infoRes.ok, true);
  assert.match(sentDms.at(-1).text, /09:00/);
  assert.match(sentDms.at(-1).text, /10:30/);
  assert.match(sentDms.at(-1).text, /Bill trận mới/);

  // 9. /stop without arg unlinks remaining 2 members.
  const stopAllRes = await sendCmd(19, "/stop");
  assert.equal(stopAllRes.unlinked, 2);
  assert.equal(store.has("memberNotificationChats/telegram_777"), false);
  assert.equal(store.get("memberNotificationSubs/team-a_m1").telegram.chatId, null);
  assert.equal(store.get("memberNotificationSubs/team-a_m3").telegram.chatId, null);
});

test("memberNotifier formats match-updated, closingSoon, adminAttendance, billUpdated, shareStatus, and manualBroadcast", async () => {
  const sent = [];
  const { db } = createFakeDb({
    "groups/team-a": { name: "FC Test", sport: "football", kind: "sports", status: "active" },
    "memberNotificationSubs/team-a_m1": {
      groupId: "team-a",
      memberId: "m1",
      events: { match: true, debt: true },
      telegram: { chatId: "111", enabled: true },
    },
    "memberNotificationSubs/team-a_m2": {
      groupId: "team-a",
      memberId: "m2",
      events: { match: true, debt: true },
      telegram: { chatId: "222", enabled: true },
    },
  });
  const notifier = createMemberNotifier({
    db,
    FieldValue: { serverTimestamp: () => "SERVER_TS" },
    telegramClient: {
      configured: true,
      sendDirect: async ({ chatId, text }) => {
        sent.push({ chatId, text });
        return { ok: true };
      },
    },
  });
  const match = { date: new Date("2026-12-30T12:00:00Z"), venueName: "Sân Mỹ Đình" };

  await notifier.sendMatchUpdated({ groupId: "team-a", match, changeLines: ["Ngày/giờ: A → B"] });
  assert.equal(sent.length, 2);
  assert.ok(sent[0].text.includes("CẬP NHẬT LỊCH"));

  sent.length = 0;
  await notifier.sendMatchClosingSoon({
    groupId: "team-a",
    match,
    excludedMemberIds: new Set(["m1"]),
    remainingLabel: "2h",
    closingLabel: "18:00",
    attendingCount: 10,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "222");

  sent.length = 0;
  await notifier.sendAttendanceAdminChanged({
    groupId: "team-a",
    memberId: "m1",
    memberName: "An",
    match,
    action: "removed",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "111");
  assert.ok(sent[0].text.includes("HỦY ĐIỂM DANH"));

  sent.length = 0;
  await notifier.sendMatchBillUpdated({
    groupId: "team-a",
    memberId: "m1",
    memberName: "An",
    match,
    changeType: "changed",
    oldAmount: 100000,
    newAmount: 120000,
  });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("100.000") && sent[0].text.includes("120.000"));

  sent.length = 0;
  await notifier.sendShareStatusChanged({
    groupId: "team-a",
    memberId: "m1",
    memberName: "An",
    match,
    status: "PENDING",
    amount: 120000,
    reason: "Chuyển nhầm",
  });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("HOÀN TÁC THANH TOÁN") && sent[0].text.includes("Chuyển nhầm"));

  sent.length = 0;
  await notifier.sendManualBroadcast({ groupId: "team-a", title: "Nghỉ lễ", body: "Hẹn tuần sau" });
  assert.equal(sent.length, 2);
  assert.ok(sent[0].text.includes("Hẹn tuần sau"));
});

test("notifySharedBillEvent sends void and payment event notices to enabled Telegram and Slack", async () => {
  const { notifySharedBillEvent, billVoidedText, billPaymentEventText, billPaidOnlineText } = require("../lib/billNotifications");
  const { db } = createFakeDb({
    "groups/netflix": { name: "Netflix", kind: "shared_bills", status: "active" },
    "groups/netflix/settings/telegram": { enabled: true, chatId: "-100123" },
    "groups/netflix/settings/slack": { enabled: true, channelId: "C123456789" },
  });
  const sentTg = [];
  const sentSlack = [];
  const res = await notifySharedBillEvent({
    db,
    groupId: "netflix",
    telegram: { configured: true, send: async (p) => { sentTg.push(p); return { ok: true }; } },
    slack: { postToSlackDetailed: async (p, t) => { sentSlack.push({ p, t }); return { ok: true }; } },
    text: billVoidedText({ title: "Netflix T12", billingDate: "2026-12-01" }, "Nhập nhầm số tiền"),
  });
  assert.equal(res.sent, 2);
  assert.equal(sentTg[0].chatId, "-100123");
  assert.ok(sentTg[0].text.includes("ĐÃ HỦY KHOẢN THU") && sentTg[0].text.includes("Nhập nhầm số tiền"));
  assert.equal(sentSlack[0].t.channelId, "C123456789");
  assert.ok(billPaymentEventText({ title: "Netflix" }, { memberName: "An", amountVnd: 50000, action: "reverse", note: "Sai GD" }).includes("CHƯA TRẢ"));
  assert.ok(billPaidOnlineText({ title: "Netflix" }, [{ name: "An", amountVnd: 50000 }], true).includes("thu đủ"));
  assert.ok(
    billPaidOnlineText(
      { title: "Netflix", reconciliation: { tier1Payout: { status: "SETTLED" } } },
      [{ name: "An", amountVnd: 50000 }],
      true
    ).includes("Đã hoàn")
  );
  assert.ok(
    billPaidOnlineText(
      { title: "Netflix", reconciliation: { tier1Payout: { status: "PENDING" } } },
      [{ name: "An", amountVnd: 50000 }],
      true
    ).includes("Chưa hoàn")
  );
});
