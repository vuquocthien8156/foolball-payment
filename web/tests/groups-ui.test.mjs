import assert from "node:assert/strict";
import { test } from "node:test";
import { mountPage, loadSource } from "./helpers.mjs";

const loadGroupMocks = () => {
  const bills = loadSource("../src/lib/bills.ts").exports;
  return {
    "@/lib/groups": loadSource("../src/lib/groups.ts").exports,
    "@/lib/bills": bills,
    "@/components/settlement/matchAnomalies": loadSource("../src/components/settlement/matchAnomalies.ts", {
      "@/lib/bills": bills,
    }).exports,
  };
};
test("group creation requires a sport and navigates to new admin", async () => {
  const calls = [], navigation = [];
  const host = mountPage("Groups", { name: "New group" }, {
    "@/lib/api": { apiRequest: async (method, path, body) => { calls.push({ method, path, body }); return method === "GET" ? [] : { id: "new-aaaa" }; } },
    "@/hooks/use-toast": { toast() {} }, "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => (path) => navigation.push(path) },
    "firebase/auth": { signOut: async () => {} }, "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  await host.page.handleCreate({ preventDefault() {} });
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  host.states.set("sport", "badminton"); host.render();
  await host.page.handleCreate({ preventDefault() {} });
  assert.equal(calls.find((call) => call.method === "POST").body.sport, "badminton");
  assert.deepEqual(navigation, ["/g/new-aaaa/admin"]);
});

test("Groups page isolates test groups in collapsible section and toggles test flag", async () => {
  const calls = [];
  const initialGroups = [
    { id: "main-1", name: "Main Badminton", sport: "badminton", kind: "sports", status: "active", role: "owner", isTest: false },
    { id: "test-1", name: "[Test] Badminton Club", sport: "badminton", kind: "sports", status: "active", role: "owner", isTest: true },
  ];
  const host = mountPage("Groups", { loading: false, groups: initialGroups }, {
    "@/lib/api": {
      apiRequest: async (method, path, body) => {
        calls.push({ method, path, body });
        if (method === "GET" && path === "/platform/groups") return initialGroups;
        if (method === "PATCH") return { ok: true };
        return {};
      },
    },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  const rendered = JSON.stringify(host.render());
  assert.ok(rendered.includes("Nhóm Thử Nghiệm (Test)"));
  assert.ok(rendered.includes(" nhóm"));

  // Expanding test section renders the group card and its "Thử nghiệm" badge
  host.states.set("isTestSectionOpen", true);
  const expanded = JSON.stringify(host.render());
  assert.ok(expanded.includes("Thử nghiệm"));

  // Toggle test-1 to non-test group
  await host.page.handleToggleTestGroup(initialGroups[1]);
  const patchCall = calls.find((c) => c.method === "PATCH" && c.path === "/platform/groups/test-1");
  assert.ok(patchCall);
  assert.equal(patchCall.body.isTest, false);
});

test("bank balance input accepts millions and formats values in VND", async () => {
  const host = mountPage("Groups", {
    loading: false,
    groups: [],
    settlementOpen: true,
    settlementData: {
      isSuperAdmin: true,
      summary: { totalPendingAmount: 1500000, totalGrossAmount: 2000000, totalCollectedAmount: 1500000, totalUncollectedAmount: 500000 },
      groups: [],
      bankLedger: [],
    },
    serverBalance: 5000000,
    balanceDraft: "5000000",
  }, {
    "@/lib/api": { apiRequest: async () => [] },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  host.page.handleActualBalanceChange("12.345.678");
  assert.equal(host.states.get("balanceDraft"), "12345678");
  host.page.handleActualBalanceChange("005000000");
  assert.equal(host.states.get("balanceDraft"), "5000000");
  const rendered = JSON.stringify(host.render());
  assert.ok(rendered.includes("5.000.000"));
  assert.ok(rendered.includes("1.500.000 VND"));
});

test("Platform Owner reconciliation tab renders fronted matches and OwnerReconciliationPanel separates PayOS, manual cash, and SYSTEM_AUTO", async () => {
  const ownerReconciliation = {
    summary: {
      frontedMatchesCount: 1,
      frontedGroupsCount: 1,
      autoPaidOtherMatchesCount: 1,
      totalFrontedGross: 1000000,
      totalExpectedPayos: 900000,
      totalPayosInBank: 700000,
      totalPendingUncollected: 100000,
      totalManualCashOutsidePayos: 100000,
      totalMissingFromBank: 200000,
      ownerAutoPaidFrontedAmount: 100000,
      ownerAutoPaidOtherAmount: 120000,
    },
    frontedMatches: [
      {
        id: "m-owner-1",
        groupId: "other-group",
        groupName: "Cầu Lông Tối T5",
        date: "2026-12-03T12:00:00.000Z",
        venueName: "Sân ABC",
        grossAmount: 1000000,
        totalAmount: 1000000,
        payosCollectedAmount: 700000,
        ownerAutoPaidAmount: 100000,
        manualCashAmount: 100000,
        pendingShareAmount: 100000,
        expectedPayosAmount: 900000,
        missingFromBankAmount: 200000,
        paidByMemberName: "Platform Owner",
        isOwnerPayer: true,
        pendingSharesCount: 1,
        manualCashMembers: [{ memberId: "m1", name: "Minh Cash", amount: 100000 }],
        pendingMembers: [{ memberId: "m2", name: "Hùng Nợ", amount: 100000 }],
      },
    ],
    autoPaidOtherMatches: [
      {
        id: "m-other-1",
        groupId: "club",
        groupName: "Football Club",
        date: "2026-12-02T12:00:00.000Z",
        venueName: "Sân XYZ",
        grossAmount: 1200000,
        totalAmount: 1200000,
        payosCollectedAmount: 960000,
        ownerAutoPaidAmount: 120000,
        manualCashAmount: 0,
        pendingShareAmount: 0,
        expectedPayosAmount: 1080000,
        missingFromBankAmount: 0,
        paidByMemberName: "Quản lý Nam",
        isOwnerPayer: false,
        pendingSharesCount: 0,
      },
    ],
  };

  // 1. Groups page includes the new Platform Owner tab with open fronted count
  const host = mountPage("Groups", {
    loading: false,
    groups: [],
    settlementOpen: true,
    settlementTab: "owner",
    settlementData: {
      isSuperAdmin: true,
      summary: { pendingMatchesCount: 0, totalPendingAmount: 0 },
      groups: [],
      bankLedger: [],
      ownerReconciliation,
    },
  }, {
    "@/lib/api": { apiRequest: async () => [] },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  const groupsOutput = JSON.stringify(host.render());
  assert.ok(groupsOutput.includes("Platform Owner"));
  assert.ok(groupsOutput.includes("Tôi ứng & Auto-paid ("));

  // 2. OwnerReconciliationPanel renders fronted summary, PayOS vs manual cash, and switches to auto-paid other matches
  let subState = { subView: "fronted", statusFilter: "ALL", groupFilter: "ALL", expandedIds: new Set(["m-owner-1"]) };
  const panelMod = loadSource("../src/components/settlement/OwnerReconciliationPanel.tsx", {
    "@/lib/bills": loadSource("../src/lib/bills.ts").exports,
    "@/lib/utils": loadSource("../src/lib/utils.ts").exports,
    react: {
      useState: (init) => {
        const val = typeof init === "function" ? init() : init;
        if (val === "fronted") return [subState.subView, (next) => { subState.subView = next; }];
        if (val === "ALL" && subState.statusFilter) return [subState.statusFilter, (next) => { subState.statusFilter = next; }];
        return [val instanceof Set ? subState.expandedIds : val, () => {}];
      },
      useMemo: (fn) => fn(),
    },
  });
  const closedMatches = [];
  const tree = JSON.stringify(panelMod.exports.OwnerReconciliationPanel({
    data: ownerReconciliation,
    settlingMatchId: null,
    batchClosing: false,
    onCloseMatch: (m) => closedMatches.push(m.id),
    onCloseReadyMatches: () => {},
  }));
  assert.ok(tree.includes("Cầu Lông Tối T5"));
  assert.ok(tree.includes("700.000 VND"));
  assert.ok(tree.includes("Minh Cash"));
  assert.ok(tree.includes("Hùng Nợ"));

  subState.subView = "auto_other";
  const otherTree = JSON.stringify(panelMod.exports.OwnerReconciliationPanel({
    data: ownerReconciliation,
    settlingMatchId: null,
    batchClosing: false,
    onCloseMatch: () => {},
    onCloseReadyMatches: () => {},
  }));
  assert.ok(otherTree.includes("Quản lý Nam"));
  assert.ok(otherTree.includes("120.000 VND"));
});

test("bank verification UI shows live diff before saving and before->after ledger rows", async () => {
  const host = mountPage("Groups", {
    loading: false,
    groups: [],
    settlementOpen: true,
    settlementTab: "pending",
    showBankLedger: true,
    serverBalance: 1150000,
    balanceDraft: "1100000",
    settlementData: {
      isSuperAdmin: true,
      summary: { totalPendingAmount: 0, totalGrossAmount: 0, totalCollectedAmount: 0, totalUncollectedAmount: 0 },
      groups: [],
      bankAnchorSummary: {
        anchorAmount: 1000000,
        anchorAt: "2026-12-04T01:00:00.000Z",
        payosInSinceAnchor: 250000,
        settleOutSinceAnchor: 100000,
        inCountSinceAnchor: 1,
        outCountSinceAnchor: 1,
        expectedBalance: 1150000,
      },
      bankLedger: [
        {
          id: "l2_in",
          type: "in",
          amount: 250000,
          delta: 250000,
          balanceBefore: 1000000,
          balanceAfter: 1250000,
          groupName: "Real Football",
          memberName: "Nguyễn Văn PayOS",
          orderCode: "998877",
          createdAt: "2026-12-04T02:00:00.000Z",
        },
      ],
    },
  }, {
    "@/lib/api": { apiRequest: async () => [] },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  const rendered = JSON.stringify(host.render());
  assert.ok(rendered.includes("Lệch -50.000 VND so với dự kiến trên app"));
  assert.ok(rendered.includes("Nguyễn Văn PayOS · Real Football · #998877"));
  assert.ok(rendered.includes("1.000.000"));
  assert.ok(rendered.includes("1.250.000"));
});

test("matchAnomalies flags manual cash, bank shortfall, share mismatch, group fallback, duplicate, and guards auto-payout", () => {
  const bills = loadSource("../src/lib/bills.ts").exports;
  const { getMatchAnomalies, isMatchSafeForAutoPayout } = loadSource("../src/components/settlement/matchAnomalies.ts", {
    "@/lib/bills": bills,
  }).exports;

  const clean = {
    id: "m-clean",
    date: "2026-12-03T10:00:00.000Z",
    grossAmount: 1000000,
    netPayoutAmount: 900000,
    totalShareAmount: 1000000,
    payosCollectedAmount: 800000,
    ownerAutoPaidAmount: 100000,
    manualCashAmount: 0,
    isFullyCollected: true,
    isManagerPayer: false,
    payoutRecipient: { accountNumber: "1234", source: "account" },
  };
  assert.equal(getMatchAnomalies(clean, [clean]).length, 0);
  assert.equal(isMatchSafeForAutoPayout(clean, [clean]), true);

  const subsidized = {
    id: "m-sub",
    date: "2026-12-01T10:00:00.000Z",
    grossAmount: 1000000,
    subsidyAmount: 200000,
    netPayoutAmount: 800000,
    totalShareAmount: 800000,
    payosCollectedAmount: 800000,
    ownerAutoPaidAmount: 0,
    manualCashAmount: 0,
    isFullyCollected: true,
    isManagerPayer: true,
  };
  assert.equal(getMatchAnomalies(subsidized, [subsidized]).length, 0);

  const bad1 = {
    id: "m-bad-1",
    date: "2026-12-04T10:00:00.000Z",
    grossAmount: 1000000,
    netPayoutAmount: 900000,
    totalShareAmount: 950000,
    payosCollectedAmount: 700000,
    ownerAutoPaidAmount: 0,
    manualCashAmount: 200000,
    manualCashMembers: [{ name: "Minh", amount: 200000 }],
    isFullyCollected: true,
    isManagerPayer: false,
    payoutRecipient: { accountNumber: "999", source: "group" },
  };
  const bad2 = { ...bad1, id: "m-bad-2", date: "2026-12-04T12:00:00.000Z" };
  const codes = Array.from(getMatchAnomalies(bad1, [bad1, bad2]), (a) => a.code);
  assert.deepEqual(codes, [
    "MANUAL_CASH",
    "BANK_SHORTFALL",
    "SHARE_MISMATCH",
    "GROUP_FALLBACK_ACCOUNT",
    "DUPLICATE_MATCH",
  ]);
  assert.equal(isMatchSafeForAutoPayout(bad1, [bad1, bad2]), false);
});

test("Groups settlement modal renders pending matches without crashing", async () => {
  const host = mountPage("Groups", {
    loading: false,
    groups: [],
    settlementOpen: true,
    settlementTab: "pending",
    settlementData: {
      isSuperAdmin: true,
      summary: {
        pendingMatchesCount: 1,
        totalPendingAmount: 1000000,
        totalGrossAmount: 1000000,
        totalCollectedAmount: 1000000,
        totalUncollectedAmount: 0,
      },
      groups: [
        {
          groupId: "g-1",
          groupName: "Football Test Settlement",
          managerName: "Thien",
          managerEmail: "thien@example.com",
          pendingCount: 1,
          pendingAmount: 1000000,
          pendingMatches: [
            {
              id: "m-pending-1",
              date: "2026-12-04T12:00:00.000Z",
              venueName: "Sân Test",
              grossAmount: 1000000,
              totalAmount: 1000000,
              netPayoutAmount: 1000000,
              totalShareAmount: 1000000,
              payosCollectedAmount: 1000000,
              ownerAutoPaidAmount: 0,
              manualCashAmount: 0,
              isFullyCollected: true,
              isManagerPayer: true,
              isOwnerPayer: false,
            },
          ],
        },
      ],
      bankLedger: [],
    },
  }, {
    "@/lib/api": { apiRequest: async () => [] },
    "@/hooks/use-toast": { toast() {} },
    "@/hooks/usePlatformAccount": { usePlatformAccount: () => ({ account: { role: "owner" } }) },
    ...loadGroupMocks(),
    "react-router-dom": { Link: "Link", useNavigate: () => () => {} },
    "firebase/auth": { signOut: async () => {} },
    "@/lib/firebase": { auth: {} },
  });
  await host.flush({ runEffects: true });
  const rendered = JSON.stringify(host.render());
  assert.ok(rendered.includes("Football Test Settlement"));
  assert.ok(rendered.includes("Sân Test"));
});


