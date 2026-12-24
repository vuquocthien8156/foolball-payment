import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { loadSource, mountPage } from "./helpers.mjs";
import { createFakeFirestore } from "./fake-firestore.mjs";

const groups = loadSource("../src/lib/groups.ts").exports;
const utils = loadSource("../src/lib/utils.ts").exports;
const { computeGroupElo } = createRequire(import.meta.url)("../../server/lib/elo.js");
const gid = "football-zigvy";
const opponent = { id: "opp", name: "Nam (FC X)", opponentTeam: "FC X", isOpponent: true };
const player = (id) => ({ id, name: id.toUpperCase() });
const court = { id: "court", description: "Court", amount: 90000, type: "EQUAL", exemptMemberIds: [], teamPercents: { A: 50, B: 50 } };

function setup(records = {}, matchId, state = {}) {
  const fake = createFakeFirestore({
    "members/a": { name: "A", groupId: gid },
    "members/b": { name: "B", groupId: gid },
    "members/opp": { ...opponent, groupId: gid },
    ...records,
  });
  const copied = [];
  const host = mountPage("SetupMatch", {
    isLoading: false, date: "2026-10-20", time: "19:30", teamCount: 2, isChallenge: true,
    teams: [
      { id: "A", name: "Đội A", percent: 50, members: [player("a"), player("b")] },
      { id: "B", name: "FC X", percent: 50, members: [opponent] },
      { id: "C", name: "Đội C", percent: 0, members: [] },
    ],
    expenseItems: [court],
    ...state,
  }, {
    "@/contexts/GroupContext": { useGroup: () => ({ groupId: gid, group: { sport: "football" } }), useGroupPath: () => (sub) => groups.groupPath(gid, sub) },
    "@/lib/groups": groups, "@/lib/utils": utils, "@/lib/firebase": { db: fake.db }, "firebase/firestore": fake.firestore,
    "react-router-dom": { useParams: () => ({ matchId }), useNavigate: () => () => {} },
    "@/hooks/use-toast": { toast() {} }, "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: null, loading: false }) },
    "@/lib/api": { postApiJson: async () => ({}) },
  }, { window: { location: { origin: "http://localhost" } }, navigator: { clipboard: { writeText: async (value) => copied.push(value) } } });
  return { ...fake, host, copied };
}

const shareAmounts = (log) => Object.fromEntries(
  log.filter((entry) => entry.op && entry.path.includes("/shares/")).map((entry) => [entry.data.memberId, entry.data.amount]),
);

test("opponent pays the whole team B part, even for a per-head expense", async () => {
  const { host, log } = setup();
  await host.page.handleSave(true);
  assert.deepEqual(shareAmounts(log), { a: 22500, b: 22500, opp: 45000 });
  const match = log.find((entry) => entry.op && /^matches\/[^/]+$/.test(entry.path));
  assert.equal(match.data.isChallenge, true);
  assert.equal(match.data.expenseItems[0].type, "SHARED");
});

test("reload keeps the opponent in team B and out of the member list", async () => {
  const { host, log } = setup({
    "matches/m1": {
      groupId: gid, isChallenge: true, teamCount: 2, expenseItems: [court],
      teamsConfig: [
        { id: "A", name: "Đội A", percent: 50, members: [{ id: "a" }, { id: "b" }] },
        { id: "B", name: "FC X", percent: 50, members: [{ id: "opp" }] },
      ],
    },
  }, "m1", { isChallenge: false, teams: [{ id: "A", members: [] }, { id: "B", members: [] }, { id: "C", members: [] }] });
  await host.page.fetchData();
  await host.flush();
  assert.equal(host.states.get("isChallenge"), true);
  assert.deepEqual(host.states.get("teams")[1].members.map((m) => m.id), ["opp"]);
  assert.equal(host.states.get("pool").some((m) => m.id === "opp"), false);
  await host.page.handleSave(false);
  assert.equal(shareAmounts(log).opp, 45000);
});

test("reset keeps the opponent; turning match mode off removes it", async () => {
  const { host } = setup();
  host.page.handleReset();
  await host.flush();
  assert.deepEqual(host.states.get("teams")[1].members.map((m) => m.id), ["opp"]);
  host.page.handleToggleChallenge(false);
  await host.flush();
  assert.equal(host.states.get("teams")[1].members.length, 0);
});

test("new opponent is saved as a payer and its link can be copied", async () => {
  const { host, log, copied } = setup();
  assert.equal(await host.page.handleCreateOpponent("FC Y", "Lan"), true);
  await host.flush();
  const created = log.find((entry) => entry.op && entry.path.startsWith("members/"));
  assert.equal(created.data.name, "Lan (FC Y)");
  assert.equal(created.data.isOpponent, true);
  assert.equal(created.data.groupId, gid);
  host.page.handleCopyOpponentLink();
  assert.ok(copied[0].startsWith("http://localhost/g/"));
  assert.ok(copied[0].endsWith(`/public/pay?opponent=${created.path.split("/")[1]}`));
});

test("match-mode games do not rate members and opponents are never ranked", async () => {
  const members = [player("a"), player("b"), opponent];
  const match = {
    id: "m1", status: "PUBLISHED", date: new Date("2026-10-20"), score: { teamA: 3, teamB: 0 },
    teamsConfig: [{ id: "A", percent: 50, members: [{ id: "a" }, { id: "b" }] }, { id: "B", percent: 50, members: [{ id: "opp" }] }],
  };
  const ranked = async (isChallenge) => JSON.stringify(await computeGroupElo(members, [{ ...match, isChallenge }], async () => []));
  const skipped = await ranked(true);
  const rated = await ranked(false);
  assert.ok(!rated.includes("Nam (FC X)"));
  assert.notEqual(skipped, rated);
});

// Mounts Pay with one published debt for a member and one for the opponent.
async function mountPay(search) {
  const stored = [];
  const members = [player("alice"), opponent];
  const snapshot = (docs) => ({ docs, forEach: (fn) => docs.forEach(fn) });
  const debts = ["alice", "opp"].map((memberId) => ({
    id: memberId,
    ref: { path: `matches/m1/shares/${memberId}`, parent: { parent: { id: "m1" } } },
    data: () => ({ groupId: gid, memberId, teamId: "B", amount: 1000, status: "PENDING" }),
  }));
  const match = { id: "m1", exists: () => true, data: () => ({ groupId: gid, status: "PUBLISHED", teamsConfig: [], date: { toDate: () => new Date("2026-10-20") } }) };
  const host = mountPage("Pay", {}, {
    "firebase/firestore": {
      doc: () => ({}), collection: (_db, name) => ({ name, filters: [] }), collectionGroup: (_db, name) => ({ name, filters: [] }),
      query: (ref, ...filters) => ({ ...ref, filters }), where: (field, op, value) => ({ field, value }), documentId: () => "id",
      getDoc: async () => match,
      getDocs: async ({ name, filters = [] }) => {
        if (name === "members") return snapshot(members.map((m) => ({ id: m.id, data: () => m })));
        if (name === "matches") return snapshot([match]);
        if (name !== "shares") return snapshot([]);
        return snapshot(debts.filter((d) => filters.every((f) => d.data()[f.field] === f.value)));
      },
    },
    "@/lib/firebase": { db: {} },
    "@/contexts/GroupContext": { useGroup: () => ({ groupId: gid }), useGroupPath: () => (sub) => groups.groupPath(gid, sub) },
    "@/contexts/LanguageContext": { useLanguage: () => ({ t: (key) => key, language: "vi", lang: "vi" }) },
    "@/lib/utils": utils, "@/lib/groups": groups, "@/hooks/use-toast": { toast() {} },
    "@/lib/notifications": { fetchStoredMemberToken: async () => null },
    "@/contexts/PWAInstallContext": { usePWAInstall: () => ({}) },
    "@/components/Rating": { Rating: "Rating" },
    recharts: {},
  }, {
    URLSearchParams,
    localStorage: { getItem: () => "alice", setItem: (...args) => stored.push(args) },
    window: { location: { href: `http://localhost/pay${search}`, search } },
  });
  await host.flush({ runEffects: true });
  return { host, stored };
}

test("pay link loads only the opponent's debts and keeps the saved member", async () => {
  const { host, stored } = await mountPay("?opponent=opp");
  assert.equal(host.states.get("selectedMemberId"), "opp");
  assert.equal(host.page.linkedOpponent.id, "opp");
  assert.equal(host.states.get("unpaidShares").map((share) => share.id).join(), "opp");
  assert.deepEqual(stored, []);
});

test("normal pay page still selects the saved member and never lists opponents", async () => {
  const { host } = await mountPay("");
  assert.equal(host.states.get("selectedMemberId"), "alice");
  assert.equal(host.page.linkedOpponent, undefined);
  assert.deepEqual(host.page.selectableMembers.map((m) => m.id), ["alice"]);
  assert.equal(host.states.get("unpaidShares").map((share) => share.id).join(), "alice");
});
