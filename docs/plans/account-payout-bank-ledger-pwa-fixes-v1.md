# Account Payout, Bank Balance Ledger, Super-Admin Auto-Paid & PWA/History Fixes (v1)

Status: in progress (2026-12-03)

## Goals

1. Move the refund (payout) bank account from group settings to the platform account settings. A person who fronts money can be in many groups, so the account is per person, not per group.
2. Keep the "real bank balance" (`platformSettings/settlement.actualBankBalance`) up to date automatically:
   - money in (PayOS webhook / verify) → increment
   - money out (super admin settles a refund to another person) → decrement
   - super admin's own share in a match → auto-marked PAID like the fronting payer.
3. Bugs:
   - Public page "Install app" installs the default football group (static manifest `start_url: /pay` → localStorage fallback → `DEFAULT_GROUP_ID`).
   - "Đối soát Hoàn tiền Nền tảng" → history tab count shows 0 until the tab is clicked.

## File Map

MODIFY
- `server/lib/platformRoutes.js` — `GET/PUT /me/payout`; payout recipient per match/payer in `/settlement/overview`; ledger decrement in `/settlement/batch-settle`; ledger entry on `/settlement/bank-balance`; recent ledger in overview.
- `server/lib/groupRoutes.js` — `GET /:groupId/matches/:matchId/payout-recipient` (manager).
- `server/lib/publicRoutes.js` — `GET /:groupId/manifest.webmanifest` (per-group PWA manifest).
- `server/index.js` — ledger increment inside `payosWebhookHandler` and `verifyPaymentHandler` transactions.
- `web/src/pages/Groups.tsx` — account settings dialog in menu; QR builders use per-match/per-payer recipient; load history count on open; show ledger.
- `web/src/pages/Config.tsx` — sports groups: replace group payout card with note → account settings. Shared-bills groups keep the group card (public portal collects money with it).
- `web/src/pages/Matches.tsx` — payout modal QR uses the new payout-recipient endpoint.
- `web/src/pages/SetupMatch.tsx` — auto-mark super admin's share PAID (SYSTEM_AUTO).
- `web/src/App.tsx` / `web/index.html` — set `<link rel="manifest">` to the per-group manifest on `/g/:gid/*` routes.

CREATE
- `server/lib/payoutRecipient.js` — `resolvePayoutRecipient({ db, groupId, payerMember, groupOwnerUid, cache })`.
- `web/src/components/settings/PayoutAccountForm.tsx` — reusable bank form (bank select, account no, holder, VietQR preview) extracted from Config.tsx.
- tests in `web/tests/` for the resolver, ledger idempotency, manifest endpoint.

OFF-LIMITS
- PayOS signature verification, shares amount math, shared-bills allocation math.

## Design

### 1. Account payout

- Storage: `platformAccounts/{uid}.payout = { bankBin, bankName, accountNumber, accountHolder, qrCodeUrl, updatedAt }`.
- API: `GET /api/platform/me/payout`, `PUT /api/platform/me/payout` (requirePlatform). Same validation as group payout (holder uppercased).
- Resolve order for a match refund recipient:
  1. payer member (`paidByMemberId`) → `member.accountUid` → that account's payout
  2. manager payer (no `paidByMemberId`) → group `ownerUid` account payout
  3. fallback: legacy `groups/{gid}/settings/payout`
  4. none → `null` (UI shows "chưa cài đặt").
- Overview returns `payoutRecipient` on each pending match and each payer group (plus `source: "account" | "group"`). Group-level `payoutRecipient` kept for back-compat.
- No data migration needed: fallback keeps old group payouts working. Managers can copy their group card into account settings once.

### 2. Bank balance ledger

- Ledger: `platformSettings/settlement/ledger/{id}` = `{ type: "in" | "out" | "set", amount, balanceAfter?, source, refId, groupId, note, createdAt, createdBy }`.
- Money in: in webhook/verify transaction, read settlement doc + `ledger/payos_{orderCode}` **before any write**. If `actualBankBalance` is a number and ledger doc not exist → `increment(totalPaid)` + create ledger doc. Idempotent by orderCode (both webhook and verify can run).
- Money out: `batch-settle` (super admin only, not `allPast`): sum `netAmount` for non-owner payers; if > 0 and balance is a number → `increment(-sum)` + ledger doc (`settle_{batchId}`).
- Manual input: `set` ledger entry (re-anchor).
- Overview returns last 20 ledger entries; Groups.tsx reconciliation box shows them.

### 3. Super admin auto-paid share

- SetupMatch builds shares: a member share is auto PAID (channel `MANUAL`, `paidMethod: SYSTEM_AUTO`) when member `isPlatformOwner === true` (same shape as linked payer). Existing PAID shares are never changed back.
- Settlement already treats `channel MANUAL` as "not money in the bank", so net refund math stays correct.

### 4. Per-group PWA manifest

- `GET /api/public/:groupId/manifest.webmanifest` → `{ name: group.name, short_name, id: "/g/{gid}/public", start_url: "/g/{gid}/public", scope: "/", display: "standalone", icons: absolute "/pwa-*.png", ... }` with `Content-Type: application/manifest+json`, short cache.
- `index.html` inline script: if path matches `/g/{gid}/`, point manifest link to the per-group manifest before the app loads (Chrome reads it at load → correct `beforeinstallprompt`). `PublicGroupOutlet` also updates the link on SPA navigation + `apple-mobile-web-app-title`.
- `/pay` legacy start_url stays for already-installed apps.

### 5. History count

- `openSettlementOverview` also calls `fetchSettlementHistory()`.

## Drift risks (report to user)

- Manual "mark paid" / cash / bank transfer outside PayOS → no auto change. User must re-anchor (type the real balance).
- `allPast` cleanup and manager-side settles (group routes) → no decrement.
- PayOS fees are not subtracted (bank receives amount minus fee if PayOS charges per transaction).
- Super admin's auto-paid share brings no money into the bank — correct, but the "expected" number will never include it.
- Typing a new balance overwrites concurrent increments that happened in the same seconds.
- Refund done outside the app (transfer without clicking settle) → balance too high until re-anchor.

## Verification

- `cd web && npm test` (node tests), `npm run build`, `npm run lint` (changed files).
- Unit tests: resolver order; ledger idempotency for repeated webhook+verify; manifest endpoint output; batch-settle decrement only for non-owner payers.

## Implementation notes (as built)

### Server
- `server/lib/settlement.js` (new): shared settlement math (`computeMatchSettlement`, `computeNetPayout`), payout helpers (`pickPayout`, `normalizePayoutInput`, `createPayoutResolver` = account payout → legacy group payout → null), bank ledger helpers (`settlementRef`, `ledgerCol`, `applyBankDelta`).
- `applyBankDelta` is a no-op until `platformSettings/settlement.actualBankBalance` is a number (anchor). It uses `FieldValue.increment` and writes a ledger doc with `balanceBefore`.
- PayOS webhook + verify (`server/index.js`): inside the existing PAID transaction, ledger id `payos_{orderCode}` → idempotent across webhook/verify retries.
- `POST /platform/settlement/bank-balance`: transaction, optional `previousBalance`, 409 `BALANCE_CHANGED` on mismatch, writes a `set` ledger entry.
- `batch-settle`: skips already `PAID_OUT` matches, one `out` entry per batch for non-owner payers only (super admin, not `allPast`, anchor exists). Returns `bankOutAmount`.
- Group route single-match payout by platform owner: `out` on PAID_OUT, `settle_reverse` `in` when reverted. Group `batch-payout` is NOT tracked.
- `GET /api/public/:groupId/manifest.webmanifest`: always 200, falls back to "Bún Pay".
- Script `server/scripts/mark-super-admin-shares-paid.js` (dry-run by default, `--apply`) backfills old PENDING super admin shares; skips shares with open PayOS `orderCode`.

### Web
- SetupMatch: super admin member share (isPlatformOwner or linked owner account) is auto PAID / SYSTEM_AUTO. The "Cannot recalculate paid bills" guard and the config-update share reset now ignore SYSTEM_AUTO shares (otherwise every match with the super admin would be locked).
- index.html inline script + `PublicGroupOutlet` point the manifest link at the per-group manifest.
- Groups.tsx: history fetched when overview opens (count visible). Account payout dialog, per-payer QR recipient, explicit balance save with `previousBalance`, ledger list. Config.tsx payout card → note for sports groups (kept for shared_bills). Matches.tsx payout modal uses `/matches/:id/payout-recipient`.

### Tests
- `web/tests/settlement-bank-ledger.test.mjs` (new), TM-09/TM-10 in `payos-checkout-and-verify.test.mjs`, fake Firestore supports `FieldValue.increment`.

### Review follow-ups (2026-12-03)
- Mixed-payer QR is now blocked (toast + no QR): group-wide "Hoàn tất cả" / "⚡ Hoàn N trận" refuse when payers have different refund accounts; settle per payer instead.
- Concurrent overwrite risk from the old list is now guarded: manual balance save sends `previousBalance`, server returns 409 `BALANCE_CHANGED` and the UI reloads.
- Members without a platform account cannot set `/me/payout`; their refund falls back to the legacy group payout (manager's account).
- Backfill script also sets `isPlatformOwner: true` on members linked to an owner account, so matches created by managers auto-mark the super admin share.
- Matches payout modal "no bank info" copy points to the account menu.
