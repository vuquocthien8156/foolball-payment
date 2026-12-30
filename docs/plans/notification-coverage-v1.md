# Notification Coverage Across All Fronts (v1)

## Problem
Several impactful mutations updated Firestore silently without alerting affected members or group channels — for example, admin rescheduling a match after people already checked in, changing amounts on a published bill, reverting a manual payment, voiding a shared bill, or running a match schedule manually. There were also two delivery bugs: `/notify/attendance-created` returned early before Slack A1 when no Web Push tokens existed, and `Dashboard.tsx` called `/notify/manual` without `groupId`.

## Scope (P0 + P1 + Telegram modal listing)
- **Sports Matches:**
  1. Match updated (`date`, `venueName`, `attendanceCloseHours`, `attendanceReminderOnly`) → `POST /notify/match-updated` sends old → new diff to Slack, Web Push, and Telegram DM, and resets `attendanceWarnedNotified`, `attendanceClosedNotified`, `lastDailyReminderDate` when date/closing window changes.
  2. Fix `/notify/attendance-created` early return so Slack A1 always sends even with 0 Web Push tokens.
  3. `POST /groups/:groupId/settings/schedule/run-now` fires match-opened notifications (Slack, Telegram DM, Web Push).
  4. `Dashboard.tsx` sends `groupId` to `/notify/manual` with optional checkboxes for Slack and Telegram DM.
  5. Editing a `PUBLISHED` match bill → `POST /notify/match-bill-updated` notifies Slack, Web Push, and only affected members via Telegram DM (`added`, `changed`, `removed`).
  6. Admin manual attendance add/remove → `POST /notify/attendance-admin-changed` notifies Slack and the affected member via Telegram DM.
  7. Unpublishing a `PUBLISHED` match back to `COMPLETED` → `POST /notify/match-unpublished`.
  8. Manual share mark PAID / revert to PENDING → `POST /notify/share-updated` (enqueues `paymentQueue` on PAID; sends urgent alert + DM with reason on revert).
  9. `checkAttendanceClose` (A3/A4) sends Telegram DM and Web Push in addition to Slack.
- **Shared Bills:**
  10. `voidBill` notifies group Telegram & Slack.
  11. `payment` confirm/reverse notifies group Telegram & Slack.
  12. PayOS `shared_bills` webhook & verify notify group Telegram & Slack.
- **Telegram UI & Bot `/info`:**
  13. List all new DM events in `MemberNotifyDialog.tsx` (`vi`, `en`, `zh`) and `INFO_TEXT` in `telegramConnections.js`.
  14. List new shared-bill events in `TelegramSettings.tsx`.

## Out of Scope
- Lineup-only drag/drop changes (to avoid noise).
- P2 payout settled DMs and ratings-published alerts (can be added in v2).
- Core PayOS pricing/ledger math and `firestore.rules`.

## Verification
- `node --test server/test/memberNotifications.test.js web/tests/server-notify-group.test.mjs web/tests/shared-bills-api.test.mjs web/tests/shared-bills-reminders.test.mjs`
- `npm --prefix web run build`
