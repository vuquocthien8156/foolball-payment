# Owner Fronted Matches & Bank Auto-Paid Reconciliation View (v1)

Date: 2026-12-04. Status: implemented (verified locally, pending commit & deploy).

## Goal

Give the **Platform Owner** (platform bank holder, `platformAccounts.role === "owner"`) a single, accurate reconciliation view to:
1. Track every match they fronted across **all** active groups (including groups where no other member fronted a match), comparing money fronted vs. real money that entered the bank via PayOS.
2. Audit all shares auto-marked `PAID` (`channel: "MANUAL"`, `paidMethod: "SYSTEM_AUTO"`) because the Super Admin holds the bank, as well as manual cash marks (`paidMethod: "MANUAL"`) that never entered the PayOS bank account.

## Problem Summary (Verified in Current Code)

1. **Owner-only groups are invisible in Settlement Overview:**
   - `server/lib/platformRoutes.js` (`GET /platform/settlement/overview`) sets `pendingCount: pendingMatchesNeedingReimbursement.length`, which filters out `isOwnerPayer === true`.
   - `web/src/pages/Groups.tsx` filters `settlementData.groups?.filter((g) => g.pendingCount > 0)`. Any group where only the Super Admin fronted matches is excluded from the UI completely.
   - Even inside visible groups, `isOwnerPayer` matches are collapsed behind `showOwnerMatches` (default `false`) and show `totalAmount` struck through (`line-through`).
2. **Real bank inflow (PayOS) is mixed with `MANUAL` / `SYSTEM_AUTO` shares:**
   - `platformRoutes.js` computes both `collectedAmount` (all `PAID` shares) and `payosCollectedAmount` (`status === "PAID" && channel !== "MANUAL"`), but `Groups.tsx` renders `match.collectedAmount` (`"Đã thu đủ"`).
   - If a group manager manually marks a player `PAID` (`channel: "MANUAL"`), the match appears fully collected even though that cash did not enter the platform PayOS bank account.
3. **No visibility into Super Admin `SYSTEM_AUTO` shares:**
   - `web/src/pages/SetupMatch.tsx` auto-marks the Super Admin's own share as `PAID` (`channel: "MANUAL"`, `paidMethod: "SYSTEM_AUTO"`) in every match they join.
   - There is no cross-group breakdown showing: (a) how much of a fronted match is the Super Admin's own `SYSTEM_AUTO` share vs. what PayOS still needs to collect from other players, and (b) how much `SYSTEM_AUTO` play cost sits inside matches fronted by other people.

## Architecture & Data Contract

### 1. Per-Match Share Breakdown (`server/lib/platformRoutes.js`)

In `GET /platform/settlement/overview`, `sharesSnap` is already fetched for every non-`PAID_OUT` match. Without extra Firestore reads, classify each share `s` into one of four mutually exclusive buckets:

| Bucket | Condition | Bank Impact |
|---|---|---|
| `payosCollectedAmount` | `s.status === "PAID" && s.channel !== "MANUAL"` | Real money entered platform bank via PayOS |
| `systemAutoAmount` (and `ownerAutoPaidAmount`) | `s.status === "PAID" && s.channel === "MANUAL" && s.paidMethod === "SYSTEM_AUTO"` | Auto-offset (no PayOS transfer); `ownerAutoPaidAmount` tracks shares belonging to a platform owner (`isOwnerMember`) |
| `manualCashAmount` | `s.status === "PAID" && s.channel === "MANUAL" && s.paidMethod !== "SYSTEM_AUTO"` | Marked paid manually outside PayOS (held by group manager / cash) |
| `pendingShareAmount` | `s.status !== "PAID"` | Unpaid (`PENDING`), not collected yet |

Return additional per-match fields on each `matchRecord`:
- `systemAutoAmount`, `ownerAutoPaidAmount`, `manualCashAmount`, `pendingShareAmount`
- `manualCashMembers`: `Array<{ memberId, name, amount }>` (non-owner manual marks so Super Admin knows who collected cash outside PayOS)
- `pendingMembers`: `Array<{ memberId, name, amount }>` (so Super Admin knows who still hasn't paid)
- `ownerAutoPaidMembers`: `Array<{ memberId, name, amount }>`

### 2. Owner-Focused Collections in `GET /platform/settlement/overview`

For `isSuperAdmin === true`, return `ownerReconciliation` in the overview payload (covers **all** active groups regardless of `pendingCount`):
- `summary`:
  - `frontedMatchesCount`: count of open `isOwnerPayer` matches
  - `totalFrontedGross`: sum of `grossAmount` across open `isOwnerPayer` matches
  - `totalPayosInBank`: sum of `payosCollectedAmount` across open `isOwnerPayer` matches
  - `totalExpectedFromMembers`: sum of `Math.max(0, grossAmount - ownerAutoPaidAmount)` (or `totalShareAmount - ownerAutoPaidAmount`) across open `isOwnerPayer` matches
  - `totalPendingUncollected`: sum of `pendingShareAmount` across open `isOwnerPayer` matches
  - `totalManualCashOutsidePayos`: sum of `manualCashAmount` across open `isOwnerPayer` matches
  - `ownerAutoPaidFrontedAmount`: sum of `ownerAutoPaidAmount` in matches fronted by Super Admin
  - `ownerAutoPaidOtherAmount`: sum of `ownerAutoPaidAmount` in open matches fronted by **other** payers
- `frontedMatches`: all open `isOwnerPayer` matches across all groups, sorted by date descending.
- `autoPaidOtherMatches`: all open `!isOwnerPayer` matches where `ownerAutoPaidAmount > 0`, sorted by date descending.

### 3. UI Design (`web/src/pages/Groups.tsx` or extracted panel component)

Add a dedicated tab in the Super Admin Settlement Dialog (`Đối soát Hoàn tiền Nền tảng`):
- Tab label: **`Tôi ứng & Auto-paid`** (with badge showing open `frontedMatchesCount`).
- **Top Summary (4 cards):**
  1. **Tổng tiền bạn đã ứng**: `totalFrontedGross` across N matches / M groups.
  2. **Thực tế đã vào bank (PayOS)**: `totalPayosInBank` vs. target from members (`totalExpectedFromMembers`).
  3. **Còn thiếu ngoài PayOS**: `totalPendingUncollected` (unpaid) + `totalManualCashOutsidePayos` (warning if managers marked cash manually).
  4. **Tiền tự trừ (`SYSTEM_AUTO`)**: total `ownerAutoPaidFrontedAmount + ownerAutoPaidOtherAmount` (your own shares not paid via PayOS because you hold the bank).
- **Section A — Trận bạn đã ứng tiền (mọi nhóm):**
  - Filter by group or status (`Tất cả` / `Chưa thu đủ PayOS` / `Đã thu đủ PayOS` / `Có thu tay`).
  - Each match card shows:
    - Group badge, date, venue, total fronted (`grossAmount`).
    - Clear 4-part equation: `PayOS vào bank` + `Phần của bạn (SYSTEM_AUTO)` + `Thu tay ngoài PayOS` + `Chưa thu` = match total.
    - Expandable/inline list of `pendingMembers` and `manualCashMembers` (so you know who still owes or which manager holds cash).
    - Action button: **`Đã vào bank đủ & Đóng đối soát`** (calls existing `POST /platform/settlement/batch-settle` / `settle-match`, marking `PAID_OUT` with `0` bank out delta).
- **Section B — Phần chơi của bạn được Auto-mark PAID (`SYSTEM_AUTO`) ở trận người khác ứng:**
  - Lists open matches fronted by other managers/members where your share was auto-marked `PAID`.
  - Explains clearly: *"Tiền phần của bạn không đi qua PayOS; khi hoàn tiền cho người ứng, phần này lấy từ số dư bank của bạn."*
- **Tab 1 (`Chờ hoàn tiền`) cleanup:**
  - Keep Tab 1 focused on reimbursing *other* payers (`!isOwnerPayer`), or keep the existing collapsible owner link as a shortcut to the new tab so numbers never confuse the "Cần hoàn ứng sân" totals.

## File Map

- CREATE: `docs/plans/owner-reconciliation-view-v1.md` (this plan)
- CREATE: `web/src/components/settlement/OwnerReconciliationPanel.tsx` (keep `Groups.tsx` clean and avoid adding more lines to a 4,291-line file)
- MODIFY: `server/lib/platformRoutes.js` — share bucket breakdown (`systemAutoAmount`, `ownerAutoPaidAmount`, `manualCashAmount`, `pendingShareAmount`, member details) + `ownerReconciliation` payload in `GET /settlement/overview`.
- MODIFY: `web/src/pages/Groups.tsx` — add `"Tôi ứng & Auto-paid"` tab for `isSuperAdmin` and render `OwnerReconciliationPanel`.
- MODIFY: `docs/plans/index.md`, `docs/index.md` — register the plan when implementation starts.
- CREATE/MODIFY Tests: `web/tests/settlement-owner-reconciliation.test.mjs` (or extend `web/tests/settlement-bank-ledger.test.mjs` & `web/tests/groups-ui.test.mjs`).
- OFF-LIMITS: `computeNetPayout` refund math in `server/lib/settlement.js`, PayOS webhook/verify logic in `server/index.js`, and `applyBankDelta` ledger rules (settling an `isOwnerPayer` match must remain a 0 bank-out delta).

## Verification Plan

1. **Backend unit tests (`web/tests/`):**
   - Group with ONLY `isOwnerPayer` matches (`pendingCount === 0`) still appears in `ownerReconciliation.frontedMatches`.
   - Share classification accurately separates `payosCollectedAmount`, `ownerAutoPaidAmount`, non-owner `systemAutoAmount`, `manualCashAmount`, and `pendingShareAmount`.
   - Open `!isOwnerPayer` match where Super Admin joined appears in `ownerReconciliation.autoPaidOtherMatches`.
   - Non-owner callers (`isSuperAdmin === false`) do not receive `ownerReconciliation` data.
2. **Frontend / UI tests (`web/tests/`):**
   - `OwnerReconciliationPanel` renders fronted match cards, highlights `manualCashAmount` warnings, shows `SYSTEM_AUTO` breakdown, and triggers settle callback.
3. **Checks:**
   - `cd web && npx tsc --noEmit`
   - `cd web && node --test tests/*.test.mjs`
   - `cd web && npm run build`
   - `cd web && npx eslint src/components/settlement/OwnerReconciliationPanel.tsx`

## Open Questions (Confirm Before Coding)

1. Should the new view cover **open matches (`payoutStatus !== "PAID_OUT"`)** only, or also include a toggle for **already-closed (`PAID_OUT`)** `SYSTEM_AUTO` matches?
2. Should `Chờ hoàn tiền` (Tab 1) keep the small collapsed owner-matches section or replace it with a link pointing to the new `"Tôi ứng & Auto-paid"` tab?

## Implementation Notes (2026-12-04)

- `server/lib/settlement.js`: added `summarizeMatchShares` (splits shares into `payosCollectedAmount`, `ownerAutoPaidAmount`, non-owner `systemAutoAmount`, `manualCashAmount`, `pendingShareAmount`, plus member summaries) and `buildOwnerReconciliation`.
- `server/lib/platformRoutes.js`: `GET /platform/settlement/overview` now returns `ownerReconciliation` (only for `isSuperAdmin === true`, covering all active groups even when `pendingCount === 0`) and exact per-match share breakdown fields.
- `web/src/components/settlement/OwnerReconciliationPanel.tsx`: built progressive-disclosure Platform Owner view with 4 summary cards, a 2-pill sub-view switcher (`Trận bạn ứng` vs `Auto-paid trận khác`), group + status filters, expandable `Chi tiết` member breakdowns (`manualCashMembers` warning vs `pendingMembers`), and single/batch closing actions.
- `web/src/pages/Groups.tsx`: added `"Tôi ứng & Auto-paid"` tab (`value="owner"`), updated dialog title to `(Platform Owner)`, replaced the old collapsed `showOwnerMatches` block in Tab 1 with a compact jump link, and reused `formatVnd` from `@/lib/bills`.
- Verification: `npx tsc --noEmit` (0 errors), `npx eslint src/components/settlement/OwnerReconciliationPanel.tsx` (0 errors), `node --test tests/*.test.mjs` (270/270 passed), `npm run build` (succeeded).

## Part 2 — Test Group Filtering & Bank Balance Before/After Verification (2026-12-04)

- `server/lib/groups.js`: added `isTestGroup(group)` (`isTest === true` or name starting with `[Test]`).
- `server/lib/platformRoutes.js`:
  - `GET /settlement/overview` and `GET /settlement/history` exclude test groups by default (optional `?includeTest=true`).
  - `bankLedger` entries now include `balanceAfter`, `groupName`, and `memberName` (resolved via batch `db.getAll` on `paymentRequests` and `members` when missing on older entries).
  - Returns `bankAnchorSummary` (`anchorAmount`, `anchorAt`, `payosInSinceAnchor`, `settleOutSinceAnchor`, `inCountSinceAnchor`, `outCountSinceAnchor`, `expectedBalance`) from the latest manual `set` anchor.
- `server/index.js`: `payosWebhookHandler` and `verifyPaymentHandler` store `memberId`, `memberName`, and `"PayOS: <memberName>"` on new ledger entries.
- `web/src/pages/Groups.tsx`:
  - Removed `onBlur` auto-save on the bank balance input (saves explicitly on Enter or `Lưu` click) so the Platform Owner can type their real bank app balance and view the live comparison (`Khớp` vs `Lệch +/-X VND`) before overwriting the anchor.
  - Displays the anchor formula (`Mốc nhập + PayOS - Hoàn = Dự kiến`) and `balanceBefore → balanceAfter` + member/group/orderCode on each row in `"Biến động số dư"`.

## Part 3 — Pre-Payout Anomaly Signals for Non-Owner Matches & Modal Width (2026-12-04)

- `server/lib/platformRoutes.js`: added `subsidyAmount` to `matchRecord` in `/settlement/overview` so subsidized matches do not false-trigger share mismatch warnings.
- `web/src/components/settlement/matchAnomalies.ts`: added `getMatchAnomalies` (`MANUAL_CASH`, `BANK_SHORTFALL`, `SHARE_MISMATCH`, `GROUP_FALLBACK_ACCOUNT`, `DUPLICATE_MATCH`) and `isMatchSafeForAutoPayout`.
- `web/src/pages/Groups.tsx`:
  - Widened the settlement dialog from `max-w-3xl` to `max-w-5xl w-[95vw]`.
  - Replaced misleading green `"Đã thu đủ"` when `manualCashAmount > 0`, added anomaly badges + `"Có N trận có dấu hiệu bất thường"` filter in Tab 1, guarded `"⚡ Hoàn N trận đã thu đủ"` via `isMatchSafeForAutoPayout`, and surfaced anomaly details inside the VietQR modal.
