# Member Telegram 1-on-1 Notifications (v1)

## Goal
Let members of **sports groups** self-register via a one-time Telegram deep link (`https://t.me/<bot>?start=mem_<token>`) to receive:
- **Shared (group-wide):**
  - Match opened (`attendance-created` and auto-scheduled matches)
  - Match cancelled (`attendance-deleted`)
- **Targeted / Personal (anti-spam, only relevant members & own data):**
  - Daily match reminders (only subscribed members who have not marked `attendance` or `not_attending`)
  - Match bill published (`/notify/match-published` — only participating members with `PENDING` share > 0 + `/g/:groupId/public/pay` link; skips non-participants, `PAID`, and `0 VND` exempt)
  - Personal debt reminders (`debtReminder` cron — only members with `PENDING` total > 0, only their own unpaid matches + `/g/:groupId/public/pay` link)

Existing PayOS payment logic, settlement ledger, Slack flows, and Telegram **group** notification flows are unchanged.

## Channel-Agnostic Data Model (server-only in `firestore.rules`)

- `memberNotificationLinks/{sha256(token)}`
  - `{ groupId, memberId, channel: "telegram", state: "waiting" | "linked" | "conflict", expiresAt, createdAt }`
  - 10-minute TTL, single-use.
- `memberNotificationSubs/{groupId}_{memberId}`
  - `{ groupId, memberId, events: { debt: true, match: true }, telegram: { chatId, linkedAt, enabled, lastError }, updatedAt }`
  - Future v2 adds `messenger: { psid, linkedAt, enabled, lastError }` without changing triggers or UI flow.
- `memberNotificationChats/telegram_{chatId}`
  - Reverse index storing `{ channel: "telegram", chatId, members: { "{groupId}_{memberId}": { groupId, memberId } }, updatedAt }`.
  - Supports one Telegram user linking across multiple sports groups; `/stop` cleanly unlinks all of them.

## Anti-Spoofing & Privacy
- Public `POST /api/public/:groupId/notifications/link` rejects already-linked members with `409 ALREADY_LINKED`.
- Only `/stop` inside Telegram or manager `DELETE /api/groups/:groupId/members/:memberId/notifications/:channel` can reset a link.
- Private `/start mem_<token>` and `/stop` run inside Firestore transactions guarded by `telegramUpdates/{update_id}`.
- `chatId` is **never** returned by public or staff API endpoints.
- Telegram `403` (`BOT_ACCESS_DENIED`) automatically sets `telegram.enabled = false` and `telegram.lastError = "BOT_ACCESS_DENIED"`.

## Key Files
- `firestore.rules`: server-only rules for the three new collections.
- `server/lib/telegram.js`: keeps `send()` negative-only for groups; adds `sendDirect()` positive-only for DMs.
- `server/lib/telegramConnections.js`: extends `receive()` for private `/start mem_<token>` and `/stop`.
- `server/lib/memberNotifier.js`: channel-agnostic dispatcher (`sendMatchOpened`, `sendMatchReminder`, `sendMatchCancelled`, `sendMemberDebt`).
- `server/lib/memberNotifyRoutes.js`: public link/status routes and manager list/unlink routes.
- `server/lib/scheduledMatches.js`: calls `memberNotifier.sendMatchOpened` after auto-creating a match.
- `server/index.js`: mounts router, hooks `/notify/attendance-created` (before `tokens.length === 0` early return), `/notify/attendance-deleted`, `debtReminder`, `dailyAttendanceReminder`, and `autoScheduledMatchCreation`.
- `web/src/components/MemberNotifyDialog.tsx`: member picker, deep link, status polling, `/stop` / manager reset hint.
- `web/src/pages/PublicPortal.tsx`: opens dialog for sports groups only.
- `web/src/pages/Members.tsx`: shows Telegram badge and manager Unlink button.

## Deploy & Webhook Check
1. Deploy Firestore rules (`firestore.rules`), backend functions, and web hosting.
2. Verify/apply Telegram webhook using [configure-telegram-webhook.js](file:///Users/thien/Documents/Coder/foolball-payment/server/scripts/configure-telegram-webhook.js):
   ```bash
   TELEGRAM_BOT_TOKEN=... \
   TELEGRAM_WEBHOOK_SECRET=... \
   TELEGRAM_WEBHOOK_URL=https://<your-domain>/api/telegram/webhook \
   node server/scripts/configure-telegram-webhook.js --apply
   ```
   The script already sets `allowed_updates: ["message", "my_chat_member"]`, which covers private `/start mem_<token>` and `/stop`.

## v2 Checklist — Facebook Messenger 1-on-1
Plug into the same `memberNotificationSubs` schema and `memberNotifier.js` `channels` list without changing event triggers, crons, or UI flow:
- [ ] Create a Facebook Page and Meta App with Messenger product enabled.
- [ ] Add `POST /api/messenger/webhook` verifying `X-Hub-Signature-256` with `APP_SECRET` (plus `GET` hub challenge verification).
- [ ] Support `m.me/<page>?ref=mem_<token>` referral payload to link `messenger.psid` using `memberNotificationLinks/{sha256(token)}` and `memberNotificationChats/messenger_{psid}`.
- [ ] Support `STOP` keyword inside Messenger to reset the link.
- [ ] Enforce Meta's **24-hour messaging window** (track `lastInteractionAt` and handle message tags / one-time notification fallback appropriately).
- [ ] Add Testers during development and complete Meta App Review (`pages_messaging`) before opening to public members.
- [ ] Register Messenger sender in `memberNotifier.js` `extraChannels` and add `"messenger"` to `SUPPORTED_CHANNELS` in `memberNotifyRoutes.js`.
