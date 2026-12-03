# PayOS Transaction Reconciliation v1

Date: 2026-12-03. Status: approved by user ("Ok đảm bảo UI UX nhé").

## Goal

A member says "I already paid" but the app still shows the share as unpaid. Let super admin and group managers load PayOS transactions, compare them with our orders, and record missed payments safely.

## Facts

- PayOS SDK `@payos/node` 2.0.3 has no "list transactions" API. Only `paymentRequests.get(orderCode)` → `{status, amount, amountPaid, amountRemaining, transactions[]}`. Status values: PENDING, CANCELLED, UNDERPAID, PAID, EXPIRED, PROCESSING, FAILED.
- Every PayOS link is created by our server, and `paymentRequests/{orderCode}` is written before the PayOS call. So mapping goes from our orders to PayOS, 1:1 by `orderCode`.
- Not covered: transfers made straight to the bank account without a PayOS link.

## Issue types

| Issue | Condition | Action |
|---|---|---|
| `UNRECORDED` | PayOS PAID, local not PAID | "Ghi nhận" (reuses `verifyPaymentHandler`) |
| `UNDERPAID` | PayOS UNDERPAID or amountPaid < amount (with a payment) | View only |
| `SHARE_UNPAID` | Local order PAID, but a share in `sharePaths` is missing or not PAID | View only + link to match |
| `PAYOS_ERROR` | PayOS lookup failed | Retry |
| `OK` | Statuses agree | Hidden by default |

## API

- `GET /api/platform/payos/reconcile?days=7|30|90&groupId=&memberId=`
  - Super admin: all groups. Others: groups they own or manage (`groupMembers` role manager/admin). 403 when `groupId` not managed.
  - PayOS lookups only for local non-PAID orders, 5 at a time, max 150 per call (`truncated: true` when capped).
- `POST /api/platform/payos/reconcile/:orderCode/record`
  - Same access check. Match orders: 409 `SHARES_CHANGED` if any stored share doc is missing (recalculated after payment) → record by hand.
  - Calls the existing verify handler (re-checks PayOS PAID, idempotent ledger `payos_{orderCode}`).

## UI

- Reusable `web/src/components/payos/PayosReconcilePanel.tsx`.
- Groups.tsx settlement dialog: 3rd tab "Giao dịch PayOS" (both super admin and manager). Load on button click.
- Matches.tsx: "Kiểm tra PayOS" on a PENDING share → dialog with the panel filtered to that member, auto-loaded.

## File map

- CREATE `server/lib/payosReconcile.js`, `web/src/components/payos/PayosReconcilePanel.tsx`, `web/tests/payos-reconcile.test.mjs`
- MODIFY `server/index.js` (mount router), `web/src/pages/Groups.tsx`, `web/src/pages/Matches.tsx`, docs index
- OFF-LIMITS: webhook/verify payment logic, settlement math

## Implementation notes (2026-12-03)

- Router `server/lib/payosReconcile.js` is mounted at `/api/platform/payos` (before `/platform`), so routes are `/reconcile` and `/reconcile/:orderCode/record`.
- `recordPayment` in `server/index.js` runs `verifyPaymentHandler` in-process with a fake `res` and returns `{status, body}`. Verify logic is unchanged.
- Orders beyond the 150-lookup cap are left out of the response (never shown as a fake "OK"); `truncated` + `lookedUp` tell the UI.
- Match dates are sent as ISO strings.
- UI: `PayosReconcilePanel` — days select, group select (when >1 group), "Tải từ PayOS", issue chips with counts (default "Cần xử lý"), PayOS status select, search (member, order code, sender name/account, reference), cards with PayOS transactions, confirm dialog before "Ghi nhận".
- Groups.tsx: tab "Giao dịch PayOS" uses `forceMount` so loaded data stays when switching tabs.
- Matches.tsx: "Kiểm tra PayOS" link under a PENDING share opens the panel for that member (auto-load).
- Tests: `web/tests/payos-reconcile.test.mjs` (6 cases). Full suite 264/264, build OK.
- Access: the router uses `requireUser` only (no `requirePlatform`), because group managers may have no `platformAccounts` doc. Rules match `resolveGroupRole`: active owner account = all groups; disabled account = none; else owned groups + `groupMembers` manager/admin. No managed group → 403.
- Checked: both `paymentRequests` writers set `createdAt` with `serverTimestamp()`; `verifyPaymentHandler` already handles `kind: "shared_bills"` (`billAllocations`) and only uses `res.status/json`.

## Fix: all rows showed "Lỗi tra cứu PayOS" (2026-12-03)

- Cause: PayOS returns `code: "101"` ("Mã thanh toán không tồn tại") for orders whose link was never created. `create-payment-link` writes `paymentRequests/{orderCode}` before calling PayOS; when `create` fails (seen 2026-11-30 → 2026-12-01, likely non-integer share amounts before commit c989cd0) the PENDING doc stays with no PayOS link. Probe in prod data: 16/20 open orders in 30 days were 101.
- Fix: code 101 → new issue `NO_LINK` (nobody could pay through it). Not counted in "Cần xử lý"; own chip "Không có link". Other lookup errors are logged with `console.warn` and the message shows on the card ("Chi tiết: ...").
- Test added (8 cases in `payos-reconcile.test.mjs`). Full suite 266/266.
- Not changed: the orphan-order write order in `create-payment-link` (off-limits payment logic). Possible follow-up: mark the order `FAILED` when PayOS `create` throws.
- Correction (from Cloud Logging): the `create` failures were PayOS `code: "215"` ("Không có gói nào đang hoạt động" — PayOS plan expired), 2 on 2026-11-30 and 6+ on 2026-12-01. Not non-integer amounts. Link creation works again from 2026-12-02 (all orders since are PAID).
