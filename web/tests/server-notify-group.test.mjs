import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
import { loadCjs } from "./load-cjs.mjs";
import { startRouter } from "./http-harness.mjs";
import groups from "../../server/lib/groups.js";
import { createFakeFirestore, Timestamp } from "./fake-firestore.mjs";
const eloHelpers = loadCjs("../../server/lib/elo.js");
const source = fs.readFileSync(new URL("../../server/index.js", import.meta.url), "utf8");
const root = ts.createSourceFile("index.js", source, ts.ScriptTarget.Latest, true);
function extract(name, context) {
  let code;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(root) === name) code = node.initializer.getText(root);
    if (ts.isCallExpression(node) && node.arguments[0]?.text === name) code = node.arguments.at(-1).getText(root);
    if (ts.isBinaryExpression(node) && node.left.getText(root) === `exports.${name}` && ts.isCallExpression(node.right)) code = node.right.arguments[1].getText(root);
    ts.forEachChild(node, visit);
  };
  visit(root);
  assert.ok(code, name);
  return vm.runInNewContext(`(${code})`, context);
}
function setup(t, extra = {}) {
  const previous = process.env.FUNCTIONS_EMULATOR;
  delete process.env.FUNCTIONS_EMULATOR;
  t.after(() => { if (previous === undefined) delete process.env.FUNCTIONS_EMULATOR; else process.env.FUNCTIONS_EMULATOR = previous; });
  const fake = createFakeFirestore({
    "members/a": { name: "Football player", fcmToken: "fake-a", autoAttendance: true },
    "members/b": { groupId: "badm-1", name: "Badminton player", fcmToken: "fake-b", autoAttendance: true },
    "notificationTokens/legacy": { token: "fake-legacy" },
    "notificationTokens/b": { groupId: "badm-1", token: "fake-b" },
    "matches/a": { status: "PUBLISHED", date: Timestamp.now(), totalAmount: 10000 },
    "matches/b": { groupId: "badm-1", status: "PUBLISHED", date: Timestamp.now(), totalAmount: 90000 },
    "matches/a/shares/a": { memberId: "a", matchId: "a", amount: 10000, status: "PENDING" },
    "matches/b/shares/b": { groupId: "badm-1", memberId: "b", matchId: "b", amount: 90000, status: "PENDING" },
    "appConfig/publicPasscode": { passcode: "fake-passcode" }, ...extra,
  });
  const pushes = [], slackCalls = [], memberDmCalls = [];
  const firestore = () => fake.db;
  const noopNotifier = {
    sendMatchOpened: async (p) => { memberDmCalls.push({ kind: "opened", ...p }); return { sent: 0 }; },
    sendMatchUpdated: async (p) => { memberDmCalls.push({ kind: "updated", ...p }); return { sent: 0 }; },
    sendMatchClosingSoon: async (p) => { memberDmCalls.push({ kind: "closingSoon", ...p }); return { sent: 0 }; },
    sendMatchClosed: async (p) => { memberDmCalls.push({ kind: "closed", ...p }); return { sent: 0 }; },
    sendMatchReminder: async (p) => { memberDmCalls.push({ kind: "reminder", ...p }); return { sent: 0 }; },
    sendMatchCancelled: async (p) => { memberDmCalls.push({ kind: "cancelled", ...p }); return { sent: 0 }; },
    sendAttendanceAdminChanged: async (p) => { memberDmCalls.push({ kind: "adminAtt", ...p }); return { sent: 0 }; },
    sendMatchUnpublished: async (p) => { memberDmCalls.push({ kind: "unpublished", ...p }); return { sent: 0 }; },
    sendMatchBillUpdated: async (p) => { memberDmCalls.push({ kind: "billUpdated", ...p }); return { sent: 0 }; },
    sendShareStatusChanged: async (p) => { memberDmCalls.push({ kind: "shareStatus", ...p }); return { sent: 0 }; },
    sendMemberDebt: async (p) => { memberDmCalls.push({ kind: "debt", ...p }); return { sent: 0 }; },
    sendMemberMatchBill: async (p) => { memberDmCalls.push({ kind: "bill", ...p }); return { sent: 0 }; },
    sendManualBroadcast: async (p) => { memberDmCalls.push({ kind: "manual", ...p }); return { sent: 0 }; },
  };
  const context = { ...groups, ...eloHelpers, process: { env: {} },
    createGroupTargets: () => ({ getSlackTarget: async (gid) => gid === groups.DEFAULT_GROUP_ID ? { webhookUrl: "https://hook.test.invalid" } : null }),
    admin: { firestore, auth: () => ({ verifyIdToken: async () => { throw new Error("NO_TOKEN"); } }) },
    FieldValue: fake.FieldValue, FieldPath: { documentId: () => "__name__" }, Timestamp, Date, Set, Map,
    getMemberNotifier: () => noopNotifier,
    generateToken: () => "test-token-123",
    console: { log() {}, error() {}, warn() {} }, TZ: "Asia/Ho_Chi_Minh",
    cfg: { TIMEZONE: "Asia/Ho_Chi_Minh", QUEUE_STALE_HOURS: 24, ATTENDANCE_WARN_HOURS_BEFORE_CLOSE: 4, REMINDER_DAILY_THRESHOLD_DAYS: 5 },
    slack: { PUBLIC_WEB_URL: "https://web.test/public", formatMatchDate: () => "Demo date", formatMatchDateOnly: () => "Demo date", formatTimestamp: () => "09:00 10/12", formatVnd: String,
      buildMemberContextBlock: ({ text }) => ({ type: "section", text: { type: "mrkdwn", text } }),
      sendBlock: async (payload) => { slackCalls.push(payload); return true; }, postToSlack: async (payload) => { slackCalls.push(payload); return true; } },
    sendPushToTokens: async (tokens, payload) => { pushes.push({ tokens, payload }); return { successCount: tokens.length, failureCount: 0 }; },
    chunkArray: (items, count) => Array.from({ length: Math.ceil(items.length / count) }, (_, i) => items.slice(i * count, (i + 1) * count)),
  };
  context.escapeSlackMrkdwn = extract("escapeSlackMrkdwn", context);
  context.timingSafeEqualStr = (a, b) => typeof a === "string" && typeof b === "string" && a === b;
  context.teamProposeLimiter = () => true;
  context.toMatchDate = extract("toMatchDate", context);
  context.collectGroupTokens = extract("collectGroupTokens", context);
  context.dispatchMatchOpened = extract("dispatchMatchOpened", context);
  context.recordMemberAction = extract("recordMemberAction", context);
  const call = async (name, body) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await extract(name, context)({ body, get: () => "test-agent", headers: {}, ip: "127.0.0.1" }, res);
    return res;
  };
  return { ...fake, context, call, pushes, slackCalls, memberDmCalls, job: (name) => extract(name, context)() };
}
test("push for group B match goes only to B tokens; auto-attendance stays in B; Slack skipped", async (t) => {
  const host = setup(t);
  assert.equal((await host.call("/notify/attendance-created", { matchId: "b", groupId: "badm-1" })).statusCode, 200);
  assert.deepEqual(Array.from(host.pushes[0].tokens), ["fake-b"]);
  assert.equal(host.records.has("matches/b/attendance/a"), false);
  assert.equal(host.records.has("matches/b/attendance/b"), true);
  assert.equal(host.slackCalls.length, 0);
});
test("legacy token without groupId counts as football", async (t) => {
  const host = setup(t);
  assert.deepEqual(Array.from(await host.context.collectGroupTokens("football-zigvy")).sort(), ["fake-a", "fake-legacy"]);
});
test("roster notification works without legacy Firestore namespace statics", async (t) => {
  const host = setup(t, { "members/a": { name: "No subscriber" }, "matches/a/rosters/A": { memberIds: ["a"] } });
  assert.equal((await host.call("/send-match-notification", { matchId: "a" })).statusCode, 200);
  assert.ok(host.log.find((entry) => entry.path === "members" && entry.constraints?.some((condition) => condition.field === "__name__")));
});
test("stored match group rejects conflicting body group across notification endpoints", async (t) => {
  const host = setup(t);
  for (const path of ["/send-match-notification", "/notify/attendance-created", "/notify/attendance-deleted", "/notify/member-action", "/notify/match-published"]) {
    const result = await host.call(path, { matchId: "a", groupId: "badm-1", memberId: "a", action: "ATTEND" });
    assert.equal(result.statusCode, 409, path);
    assert.equal(result.body.error, "MIXED_GROUP", path);
  }
});
test("member-action rejects missing match and another-group member, ignores spoofed name; queue entry has groupId", async (t) => {
  const host = setup(t);
  assert.equal((await host.call("/notify/member-action", { matchId: "missing", memberId: "a", memberName: "probe6726", action: "CANCEL_ATTEND" })).statusCode, 404);
  assert.equal((await host.call("/notify/member-action", { matchId: "a", memberId: "b", memberName: "Provided", action: "ATTEND" })).statusCode, 409);
  assert.equal((await host.call("/notify/member-action", { matchId: "b", memberId: "b", memberName: "probe6726", action: "ATTEND" })).statusCode, 200);
  const queued = [...host.records].find(([path]) => path.startsWith("slackQueue/"))[1];
  assert.equal(queued.groupId, "badm-1");
  assert.equal(queued.memberName, "Badminton player");
  assert.equal(host.slackCalls.length, 0);
});
test("public attendance mount reuses member-action queues and immediate cancellation", async (t) => {
  const host = setup(t, { "groups/football-zigvy": { status: "active" }, "matches/a": { status: "PENDING", date: Timestamp.now() } });
  const require = createRequire(new URL("../../server/package.json", import.meta.url));
  host.context.apiRoutes = require("express").Router();
  const authStub = { createAuthMiddleware: () => ({ optionalUser: (_req, _res, next) => next() }) };
  host.context.createPublicRouter = loadCjs("../../server/lib/publicRoutes.js", { "./groups": groups, "./auth": authStub }).createPublicRouter;
  const mount = root.statements.find((node) => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(root) === "apiRoutes.use" && node.expression.arguments[0]?.text === "/public");
  assert.ok(mount, "public router must be mounted from the actual server entry point");
  vm.runInNewContext(mount.getText(root), host.context);
  const http = await startRouter(host.context.apiRoutes); t.after(http.close);
  const request = async (action) => {
    const res = await fetch(`${http.url}/public/football-zigvy/attendance`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memberId: "a", matchId: "a", action }) });
    assert.equal(res.status, 200);
  };
  await request("attending");
  await request("not_attending");
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.slackCalls[0].attachments[0].color, "danger");
  await request("attending");
  const queued = [...host.records].filter(([path]) => path.startsWith("slackQueue/")).map(([, data]) => data);
  assert.deepEqual(queued.map((data) => data.type), ["ATTEND", "CANCEL_NOT_ATTEND", "ATTEND"]);
  assert.ok(queued.every((data) => data.groupId === "football-zigvy" && data.memberName === "Football player"));
});
test("debtReminder groups by group and never includes Badminton in Football Slack", async (t) => {
  const host = setup(t);
  await host.job("debtReminder");
  const payloadText = (p) => [p.bodyMarkdown || "", ...(p.extraBlocks || []).map((b) => JSON.stringify(b))].join("\n");
  assert.equal(host.slackCalls.length, 1);
  assert.ok(payloadText(host.slackCalls[0]).includes("Football player"));
  assert.equal(payloadText(host.slackCalls[0]).includes("Badminton player"), false);
  assert.equal(host.slackCalls[0].cta.url, "https://web.test/public/pay");
  assert.equal(groups.publicUrlFor("badm-1", "https://web.test/public"), "https://web.test/g/badm-1/public");
});
test("teams/propose and teams/lock reject non-football match 404", async (t) => {
  const host = setup(t);
  for (const path of ["/teams/propose", "/teams/lock"]) {
    const result = await host.call(path, { matchId: "b", token: "fake", passcode: "fake-passcode", teamsConfig: [{ id: "A", members: [] }] });
    assert.equal(result.statusCode, 404);
    assert.equal(result.body.error, "NOT_FOUND");
  }
});
test("attendance and payment queue flushes keep groups separate and remove processed items", async (t) => {
  const host = setup(t, {
    "slackQueue/a": { matchId: "a", type: "ATTEND", memberName: "Football player", matchDateLabel: "Demo" },
    "slackQueue/b": { groupId: "badm-1", matchId: "b", type: "ATTEND", memberName: "Badminton player", matchDateLabel: "Demo" },
    "paymentQueue/a": { memberName: "Football player", totalPaid: 10000, affectedMatchIds: ["a"] },
    "paymentQueue/b": { groupId: "badm-1", memberName: "Badminton player", totalPaid: 90000, affectedMatchIds: ["b"] },
    "slackQueue/change-a": { matchId: "a", type: "NOT_ATTEND", memberName: "Football player", matchDateLabel: "Demo" },
    "slackQueue/change-b": { groupId: "badm-1", matchId: "b", type: "NOT_ATTEND", memberName: "Badminton player", matchDateLabel: "Demo" },
  });
  await host.job("flushAttendQueue");
  await host.job("flushPaymentQueue");
  await host.job("flushAttendanceChangeQueue");
  assert.equal(host.slackCalls.length, 3);
  assert.ok(host.slackCalls.every((payload) => !JSON.stringify(payload).includes("Badminton player")));
  assert.equal([...host.records.keys()].some((path) => /^(slackQueue|paymentQueue)\//.test(path)), false);
});

test("closing and daily reminder jobs keep group Slack isolation and idempotent flags", async (t) => {
  for (const name of ["checkAttendanceClose", "dailyAttendanceReminder"]) {
    const date = Timestamp.fromMillis(Date.now() + 3 * 86400000);
    const host = setup(t, {
      "matches/a": { status: "PENDING", date },
      "matches/b": { groupId: "badm-1", status: "PENDING", date },
    });
    host.context.computeClosingTime = () => new Date(Date.now() + (name === "checkAttendanceClose" ? -60000 : 2 * 86400000));
    host.context.getTzOffsetMs = extract("getTzOffsetMs", host.context);
    host.context.startOfDayInTz = extract("startOfDayInTz", host.context);
    await host.job(name);
    assert.equal(host.slackCalls.length, 1, name);
    assert.ok(host.records.get("matches/a")[name === "checkAttendanceClose" ? "attendanceClosedNotified" : "lastDailyReminderDate"]);
    await host.job(name);
    assert.equal(host.slackCalls.length, 1, "retry must not repeat default group Slack");
  }
});

test("server imports Firestore sentinels without legacy namespace statics", () => {
  const declarations = root.statements.filter(ts.isVariableStatement);
  const imported = declarations.find((node) => node.getText(root).includes('require("firebase-admin/firestore")'));
  assert.ok(imported, "modular import required by Functions emulator worker");
  const sentinels = vm.runInNewContext(`${imported.getText(root)}; ({ FieldValue, Timestamp, FieldPath })`, {
    require(name) {
      assert.equal(name, "firebase-admin/firestore");
      return { FieldValue: { serverTimestamp: () => "sentinel" }, Timestamp, FieldPath: { documentId: () => "__name__" } };
    },
  });
  assert.equal(sentinels.FieldValue.serverTimestamp(), "sentinel");
  assert.equal(sentinels.Timestamp, Timestamp);
  assert.equal(sentinels.FieldPath.documentId(), "__name__");
  assert.doesNotMatch(source, /admin\.firestore\.(?:FieldValue|Timestamp|FieldPath)/);
});

test("teams/propose and teams/lock include total ELO and per-player ELO in Slack messages", async (t) => {
  const host = setup(t, {
    "matches/a": { status: "PUBLISHED", date: Timestamp.fromMillis(Date.now() + 86400000), totalAmount: 10000 },
    "members/a": { name: "Nguyễn Văn A", elo: 1120 },
    "members/a2": { name: "Trần Văn B", elo: 980 },
    "members/b1": { name: "Lê Văn C", elo: 1040 },
  });
  const proposeRes = await host.call("/teams/propose", {
    matchId: "a",
    passcode: "fake-passcode",
    teamsConfig: [
      {
        id: "A",
        name: "Đội A",
        members: [
          { id: "a", name: "Nguyễn Văn A" },
          { id: "a2", name: "Trần Văn B" },
        ],
      },
      {
        id: "B",
        name: "Đội B",
        members: [{ id: "b1", name: "Lê Văn C" }],
      },
    ],
  });
  assert.equal(proposeRes.statusCode, 200);
  assert.equal(host.slackCalls.length, 1);
  const proposeMsg = JSON.stringify(host.slackCalls[0]);
  assert.ok(proposeMsg.includes("Nguyễn Văn A") && proposeMsg.includes("1120"), proposeMsg);
  assert.ok(proposeMsg.includes("Trần Văn B") && proposeMsg.includes("980"), proposeMsg);
  assert.ok(proposeMsg.includes("Lê Văn C") && proposeMsg.includes("1040"), proposeMsg);
  assert.ok(proposeMsg.includes("2100"), `Expected team A total ELO 2100 in:\n${proposeMsg}`);
  assert.ok(proposeMsg.includes("1040"), `Expected team B total ELO 1040 in:\n${proposeMsg}`);
  assert.ok(proposeMsg.includes("3140"), `Expected match total ELO 3140 in:\n${proposeMsg}`);

  const lockRes = await host.call("/teams/lock", {
    matchId: "a",
    token: proposeRes.body.token,
  });
  assert.equal(lockRes.statusCode, 200);
  assert.equal(host.slackCalls.length, 2);
  const lockMsg = JSON.stringify(host.slackCalls[1]);
  assert.ok(lockMsg.includes("1120") && lockMsg.includes("980") && lockMsg.includes("1040"), lockMsg);
  assert.ok(lockMsg.includes("2100") && lockMsg.includes("3140"), lockMsg);
});

test("attendance-created sends Slack A1 even when group has zero Web Push tokens", async (t) => {
  const host = setup(t, {
    "members/a": { name: "No Push Player" },
    "notificationTokens/legacy": { groupId: "other-group", token: "other-token" },
    "matches/a": { status: "PENDING", date: Timestamp.fromMillis(Date.now() + 86400000), totalAmount: 500000 },
  });
  const res = await host.call("/notify/attendance-created", { matchId: "a" });
  assert.equal(res.statusCode, 200);
  assert.equal(host.pushes.length, 0);
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.memberDmCalls.some((c) => c.kind === "opened"), true);
});

test("match-updated skips when unchanged, notifies + resets gate flags when date/venue change", async (t) => {
  const futureDate = Timestamp.fromMillis(Date.now() + 3 * 86400000);
  const oldDateIso = new Date(Date.now() + 2 * 86400000).toISOString();
  const host = setup(t, {
    "matches/a": {
      status: "PENDING",
      date: futureDate,
      venueName: "Sân mới",
      attendanceCloseHours: 6,
      attendanceWarnedNotified: true,
      attendanceClosedNotified: true,
      lastDailyReminderDate: "2026-12-29",
    },
  });
  const unchanged = await host.call("/notify/match-updated", {
    matchId: "a",
    previous: { date: futureDate.toDate().toISOString(), venueName: "Sân mới", attendanceCloseHours: 6 },
  });
  assert.equal(unchanged.body.skipped, true);
  assert.equal(host.slackCalls.length, 0);

  const changed = await host.call("/notify/match-updated", {
    matchId: "a",
    previous: { date: oldDateIso, venueName: "Sân cũ", attendanceCloseHours: 12 },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.body.resetGateFlags, true);
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.memberDmCalls.some((c) => c.kind === "updated"), true);
  assert.equal(host.records.get("matches/a").attendanceWarnedNotified, false);
  assert.equal(host.records.get("matches/a").attendanceClosedNotified, false);
  assert.equal(host.records.get("matches/a").lastDailyReminderDate, null);
});

test("match-bill-updated notifies only changed members on PUBLISHED match", async (t) => {
  const host = setup(t, {
    "matches/a": { status: "PUBLISHED", date: Timestamp.fromMillis(Date.now() + 86400000), totalAmount: 200000 },
    "members/a": { name: "An" },
  });
  const res = await host.call("/notify/match-bill-updated", {
    matchId: "a",
    changes: [
      { memberId: "a", changeType: "changed", oldAmount: 100000, newAmount: 120000 },
    ],
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.updatedCount, 1);
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.memberDmCalls.filter((c) => c.kind === "billUpdated").length, 1);
});

test("share-updated queues payment on PAID and sends immediate Slack+DM alert on PENDING revert", async (t) => {
  const host = setup(t, {
    "matches/a": { status: "PUBLISHED", date: Timestamp.fromMillis(Date.now() + 86400000), totalAmount: 100000 },
    "members/a": { name: "An" },
  });
  const paidRes = await host.call("/notify/share-updated", { matchId: "a", memberId: "a", status: "PAID", amount: 50000 });
  assert.equal(paidRes.statusCode, 200);
  assert.equal([...host.records.keys()].some((k) => k.startsWith("paymentQueue/")), true);
  assert.equal(host.slackCalls.length, 0);

  const revertRes = await host.call("/notify/share-updated", {
    matchId: "a",
    memberId: "a",
    status: "PENDING",
    amount: 50000,
    reason: "Sai người chuyển",
  });
  assert.equal(revertRes.statusCode, 200);
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.memberDmCalls.filter((c) => c.kind === "shareStatus" && c.status === "PENDING").length, 1);
});

test("manual broadcast honors sendSlack and sendTelegram even with zero push tokens", async (t) => {
  const host = setup(t, {
    "members/a": { name: "An" },
    "notificationTokens/legacy": { groupId: "other-group", token: "other-token" },
  });
  const res = await host.call("/notify/manual", {
    groupId: "football-zigvy",
    title: "Lịch nghỉ",
    body: "Tuần này nghỉ lễ",
    sendSlack: true,
    sendTelegram: true,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(host.slackCalls.length, 1);
  assert.equal(host.memberDmCalls.some((c) => c.kind === "manual"), true);
});

test("flushPaymentQueue includes reimbursement status in C1 and C2 notifications", async (t) => {
  const host = setup(t, {
    "groups/football-zigvy": { name: "Football", ownerDisplayName: "Thiên Bún" },
    "members/payer1": { groupId: "football-zigvy", name: "Thiên Sứ" },
    "matches/m-paid": {
      groupId: "football-zigvy",
      status: "PUBLISHED",
      date: Timestamp.now(),
      totalAmount: 200000,
      paidByMemberId: "payer1",
      paidByMemberName: "Thiên Sứ",
      payoutStatus: "PAID_OUT",
      paidOutAt: Timestamp.now(),
      payoutNetAmount: 180000,
      payoutTransferMemo: "HOAN 1234",
      payoutNote: "CK HOAN 1234",
    },
    "matches/m-paid/shares/s1": { memberId: "a", matchId: "m-paid", amount: 200000, status: "PAID" },
    "matches/m-unpaid": {
      groupId: "football-zigvy",
      status: "PUBLISHED",
      date: Timestamp.now(),
      totalAmount: 150000,
      paidByMemberId: "payer1",
      paidByMemberName: "Thiên Sứ",
      payoutStatus: "COLLECTING",
    },
    "matches/m-unpaid/shares/s1": { memberId: "a", matchId: "m-unpaid", amount: 150000, status: "PAID" },
    "paymentQueue/q1": { groupId: "football-zigvy", memberName: "An", totalPaid: 350000, affectedMatchIds: ["m-paid", "m-unpaid"] },
  });
  await host.job("flushPaymentQueue");
  assert.equal(host.slackCalls.length, 3); // C1 + 2x C2
  const c1 = host.slackCalls.find((c) => c.headerText.includes("Cập nhật thanh toán"));
  assert.ok(c1.footerMarkdown.includes("Đã hoàn ứng"));
  assert.ok(c1.footerMarkdown.includes("Chưa hoàn ứng"));
  const c2s = host.slackCalls.filter((c) => c.headerText.includes("thu đủ tiền"));
  assert.equal(c2s.length, 2);
  const c2Paid = c2s.find((c) => c.bodyMarkdown.includes("Đã hoàn"));
  assert.ok(c2Paid);
  assert.ok(c2Paid.bodyMarkdown.includes("Thiên Sứ"));
  assert.ok(c2Paid.bodyMarkdown.includes("HOAN 1234"));
  assert.ok(c2Paid.fallbackText.includes("Đã hoàn ứng"));
  const c2Unpaid = c2s.find((c) => c.bodyMarkdown.includes("Chưa hoàn"));
  assert.ok(c2Unpaid);
  assert.ok(c2Unpaid.bodyMarkdown.includes("Thiên Sứ"));
  assert.ok(c2Unpaid.fallbackText.includes("Chưa hoàn ứng"));
});

test("flushPaymentQueue marks early-reimbursed pending match as Đã hoàn ứng sớm in C1", async (t) => {
  const host = setup(t, {
    "matches/m-early": {
      groupId: "football-zigvy",
      status: "PUBLISHED",
      date: Timestamp.now(),
      totalAmount: 200000,
      payoutStatus: "PAID_OUT",
    },
    "matches/m-early/shares/s1": { memberId: "a", matchId: "m-early", amount: 100000, status: "PAID" },
    "matches/m-early/shares/s2": { memberId: "b", matchId: "m-early", amount: 100000, status: "PENDING" },
    "paymentQueue/q1": { groupId: "football-zigvy", memberName: "An", totalPaid: 100000, affectedMatchIds: ["m-early"] },
  });
  await host.job("flushPaymentQueue");
  assert.equal(host.slackCalls.length, 1);
  assert.ok(host.slackCalls[0].footerMarkdown.includes("Đã hoàn ứng sớm"));
});
