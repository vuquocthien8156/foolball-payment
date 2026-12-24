import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSource, mountPage } from "./helpers.mjs";
import { createFakeFirestore } from "./fake-firestore.mjs";
import { createFakeAuth } from "./fake-auth.mjs";
import { startRouter } from "./http-harness.mjs";
import { loadCjs } from "./load-cjs.mjs";

const groups = loadSource("../src/lib/groups.ts").exports;
const utils = loadSource("../src/lib/utils.ts").exports;
const gid = "badm-1";
const court = (amount) => ({ id: "court", description: "Court", amount, type: "SHARED", exemptMemberIds: [], teamPercents: { A: 50, B: 50, C: 0 } });
const teamsConfig = (a, b) => [
  { id: "A", name: a, percent: 60, members: [{ id: "a" }] },
  { id: "B", name: b, percent: 40, members: [{ id: "b" }] },
];
const lastMatch = { teamCount: 2, venueName: "Last court", kickoffTime: "20:30", attendanceCloseHours: 5, expenseItems: [court(111000)], teamsConfig: teamsConfig("Last A", "Last B") };
const template = {
  id: "t1", name: "Thursday", isDefault: true, venueName: "Template court", kickoffTime: "18:00", attendanceCloseHours: 24,
  expenseItems: [court(999000)], teamsConfig: teamsConfig("Reds", "Blues"),
  schedule: { enabled: true, dayOfWeek: 2, createHour: 9, matchDayOfWeek: 4, matchTime: "19:00" },
};

function setup(templates) {
  const fake = createFakeFirestore({
    "members/a": { name: "A", groupId: gid }, "members/b": { name: "B", groupId: gid },
    [`groups/${gid}/settings/lastMatch`]: lastMatch,
  });
  const saved = [];
  const groupPath = (sub) => groups.groupPath(gid, sub);
  const host = mountPage("SetupMatch", { isLoading: false }, {
    "@/contexts/GroupContext": { useGroup: () => ({ groupId: gid, group: { sport: "football" } }), useGroupPath: () => groupPath },
    "@/lib/groups": groups, "@/lib/utils": utils, "@/lib/firebase": { db: fake.db }, "firebase/firestore": fake.firestore,
    "react-router-dom": { useParams: () => ({}), useNavigate: () => () => {} },
    "@/hooks/use-toast": { toast() {} }, "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: null, loading: false }) },
    "@/lib/api": {
      postApiJson: async () => ({}),
      apiRequest: async (method, path, body) => {
        if (method === "GET") return templates;
        saved.push(body);
        return { id: body.id || "new-id" };
      },
    },
  });
  const load = async () => { await host.page.fetchData(); host.render(); };
  return { ...fake, host, saved, load };
}
const members = (host) => host.states.get("teams").flatMap((team) => team.members);
const plain = (value) => JSON.parse(JSON.stringify(value));

test("a new match uses the default template alone, without players", async () => {
  const { host, load } = setup([template]);
  await load();
  assert.equal(host.states.get("venueName"), "Template court");
  assert.equal(host.states.get("time"), "18:00");
  assert.equal(host.states.get("attendanceCloseHours"), 24);
  assert.equal(host.states.get("expenseItems")[0].amount, 999000);
  assert.deepEqual(plain(host.states.get("teams").slice(0, 2).map((t) => [t.name, t.percent])), [["Reds", 60], ["Blues", 40]]);
  assert.equal(members(host).length, 0);
  assert.equal(host.states.get("pool").length, 2);
  assert.equal(host.states.get("prefillSource"), "t1");
});

test("without a default template the last match fills the form, without players", async () => {
  const { host, load } = setup([{ ...template, isDefault: false }]);
  await load();
  assert.equal(host.states.get("venueName"), "Last court");
  assert.equal(host.states.get("time"), "20:30");
  assert.equal(host.states.get("expenseItems")[0].amount, 111000);
  assert.equal(members(host).length, 0);
  assert.equal(host.states.get("prefillSource"), "last");
});

test("the last match can be chosen back after a template", async () => {
  const { host, load } = setup([template]);
  await load();
  host.page.handleSelectSource("last");
  host.render();
  assert.equal(host.states.get("venueName"), "Last court");
  assert.equal(host.states.get("expenseItems")[0].amount, 111000);
  assert.equal(host.states.get("prefillSource"), "last");
});

test("overwriting a template keeps its schedule and stores no players", async () => {
  const { host, saved, load } = setup([template]);
  await load();
  host.states.set("templateSaveMode", "overwrite");
  host.states.set("isDefaultTemplate", true);
  host.render();
  await host.page.handleSaveTemplate();
  assert.equal(saved[0].id, "t1");
  assert.equal(saved[0].name, "Thursday");
  assert.equal(saved[0].isDefault, true);
  assert.deepEqual(plain(saved[0].schedule), template.schedule);
  assert.deepEqual(plain(saved[0].teamsConfig.map((t) => [t.name, t.members])), [["Reds", []], ["Blues", []]]);
});

test("a new template has no schedule and stores no players", async () => {
  const { host, saved, load } = setup([template]);
  await load();
  host.states.set("templateSaveMode", "new");
  host.states.set("newTemplateName", "Sunday");
  host.render();
  await host.page.handleSaveTemplate();
  assert.equal(saved[0].id, undefined);
  assert.equal(saved[0].name, "Sunday");
  assert.equal(saved[0].schedule, null);
  assert.equal(saved[0].teamsConfig.every((t) => t.members.length === 0), true);
});

async function scheduleHost(t, records) {
  const fake = createFakeFirestore({
    "groups/badminton-club": { name: "Club", sport: "badminton", status: "active", ownerUid: "owner-uid" },
    "groupMembers/badminton-club_owner-uid": { groupId: "badminton-club", uid: "owner-uid", role: "owner", tabs: "*" },
    "platformAccounts/owner-uid": { role: "user", status: "active" },
    ...records,
  });
  const lib = (name, mocks) => loadCjs(`../../server/lib/${name}.js`, mocks);
  const { createGroupRouter } = lib("groupRoutes", {
    "./settlement": lib("settlement"), "./auth": lib("auth"), "./groups": lib("groups"),
    "./scheduledMatches": lib("scheduledMatches", { "./groups": lib("groups") }),
  });
  const host = await startRouter(createGroupRouter({ db: fake.db, auth: createFakeAuth({ users: [{ uid: "owner-uid" }] }).auth, FieldValue: fake.FieldValue, slack: {}, env: {} }));
  t.after(host.close);
  const request = async (method, path, body) => {
    const res = await fetch(host.url + path, { method, headers: { Authorization: "Bearer uid:owner-uid", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { ...fake, request };
}
// Match times are Vietnam time (UTC+7).
const vietnam = (date) => { const d = new Date(new Date(date).getTime() + 7 * 3600 * 1000); return [d.getUTCDay(), d.toISOString().slice(11, 16)]; };
const templatePath = "groups/badminton-club/templates/t1";
const schedulePath = "groups/badminton-club/settings/schedule";

test("run now uses the saved day and time of each schedule", async (t) => {
  const { request, records } = await scheduleHost(t, {
    [templatePath]: { name: "Sat", kickoffTime: "18:00", schedule: { enabled: true, dayOfWeek: 1, createHour: 9, matchDayOfWeek: 6, matchTime: "07:30" }, teamsConfig: teamsConfig("Reds", "Blues") },
    [schedulePath]: { enabled: true, matchDayOfWeek: 0, matchTime: "16:00" },
  });
  const fromGroup = await request("POST", "/badminton-club/settings/schedule/run-now", {});
  assert.deepEqual(vietnam(records.get(`matches/${fromGroup.data.matchId}`).date), [0, "16:00"]);
  const fromTemplate = await request("POST", "/badminton-club/settings/schedule/run-now", { templateId: "t1" });
  const match = records.get(`matches/${fromTemplate.data.matchId}`);
  assert.deepEqual(vietnam(match.date), [6, "07:30"]);
  assert.deepEqual(plain(match.teamsConfig.map((team) => [team.name, team.percent, team.members])), [["Reds", 60, []], ["Blues", 40, []]]);
});

test("the group schedule can be deleted and reports whether it exists", async (t) => {
  const { request, records } = await scheduleHost(t, { [schedulePath]: { enabled: false, templateId: null } });
  assert.equal((await request("GET", "/badminton-club/settings/schedule")).data.exists, true);
  assert.equal((await request("DELETE", "/badminton-club/settings/schedule")).status, 200);
  assert.equal(records.has(schedulePath), false);
  assert.equal((await request("GET", "/badminton-club/settings/schedule")).data.exists, false);
});
