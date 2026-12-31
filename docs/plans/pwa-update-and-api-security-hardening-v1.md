# PWA Auto-Update & API Security Hardening (v1)

Status: completed (2026-12-31)

Commits on `main`:
- `1cdd5a6` — `fix(pwa): ensure fresh HTML/SW headers, NetworkFirst nav order, and update prompt`
- `d7d61dd` — `fix(security): require staff auth, check match exists, and ignore spoofed name on /notify/member-action`
- `059c415` — `fix(security): harden payment cancel/verify/create and teams endpoints`
- `cbf788f` — `chore(security): raise public payment rate limits and add structured security logging`
- `d00aab4` — `fix(security): read real client IP from forwarded headers for logging and rate limits`

---

## Part 1 — PWA Auto-Update & Firebase Hosting Cache Fix

### Problem
Users asked whether the public app was cached and whether a hard reload was required to receive new features. Investigation found:
1. `web/public/sw.js` registered `precacheAndRoute(self.__WB_MANIFEST || [])` **before** `NetworkFirst` navigation routing. Because Workbox checks `pathname + "index.html"` for URLs ending in `/`, requests to `/` matched precached `index.html` (Cache-First) before `NetworkFirst` ever ran.
2. `firebase.json` used parenthesized alternation globs such as `/(sw.js|firebase-messaging-sw.js|registerSW.js)` and `/(g|platform|...)/`, which **Firebase Hosting did not match**. Live headers confirmed `/sw.js`, `/index.html`, `/pay`, and `/g/football/public` were all served with `Cache-Control: max-age=3600`.
3. `web/src` had no `controllerchange` listener, no periodic/visibility `registration.update()` check, and no `vite:preloadError` recovery for stale lazy-loaded route chunks.

### Changes (`1cdd5a6`)
- **`firebase.json`** (both `thienbun-payment` and `foolball-payment` sites):
  - Replaced non-matching parenthesized globs with explicit literal paths.
  - Set `Cache-Control: no-cache, no-store, must-revalidate` on `/`, `/index.html`, `/sw.js`, `/registerSW.js`, `/firebase-messaging-sw.js`, `/manifest.json`, `/manifest.webmanifest`, `/g/**`, `/pay`, `/login`, `/me`, `/platform`, `/platform/**`, `/invite/**`, `/join/**`, `/public/**`, `/admin/**`, `/payment-success`, `/payment-cancel`, `/first-password`.
  - Set `Cache-Control: public, max-age=31536000, immutable` on `/assets/**`.
  - Left `/api/**` response headers untouched.
- **`web/public/sw.js`**:
  - Added `cleanupOutdatedCaches()` and `matchPrecache("index.html")` offline fallback.
  - Moved `NetworkFirst` (`navigation-cache`, `networkTimeoutSeconds: 5`) **before** `precacheAndRoute(...)` so `/` and all SPA routes fetch fresh HTML when online.
- **`web/src/components/AppUpdateWatcher.tsx`** (new) & **`web/src/App.tsx`**:
  - Checks `reg.update()` on `visibilitychange` (tab/PWA focus) and every 30 minutes.
  - Shows a persistent Sonner toast (`vi`/`en`/`zh`) with a Reload action on `controllerchange` (skips first-ever install via `hadController` flag; does not force-reload mid-form or mid-payment).
  - Handles `vite:preloadError` with `event.preventDefault()` and a single guarded reload (`sessionStorage` 30s cooldown).

### Verification
- `cd web && npm run build`: succeeded; inspected `dist/sw.js` and confirmed `navigation-cache` (`NetworkFirst`) is registered before `precacheAndRoute`.
- `npx tsc --noEmit`, `eslint` on touched files, and `firebase.json` JSON validation: passed.
- Deployed `firebase deploy --only hosting` to both sites.
- Live header checks on `https://thienbun-payment.web.app`:
  - `/`, `/index.html`, `/g/football/public`, `/pay`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest` → `cache-control: no-cache, no-store, must-revalidate`
  - `/assets/index-2_lyoR-R.js` → `cache-control: public, max-age=31536000, immutable`
  - `/api/public/football/manifest.webmanifest` → `cache-control: public, max-age=300` (unchanged)

### Note on `origin/main` sync
While pushing `1cdd5a6`, `origin/main` contained a newer unrelated commit (`fb73338`: *feat(accounts): add avatar upload with group override/account fallback and redesign /me UI*) with zero file overlap. `1cdd5a6` was rebased onto `fb73338`. Because the hosting deploy ran before pulling `fb73338`, rebuild and redeploy hosting from `main` when ready to ship `fb73338`'s frontend changes.

---

## Part 2 — Security Incident & API Hardening

### Incident Timeline (2026-12-31, GMT+7)
Evidence from Slack screenshots and `firebase functions:log --only api`:
- **~11:48:23 AM (`04:48:23Z`)**: Unauthenticated call hit `POST /api/payment/cancel/:orderCode` (`cancelPaymentHandler`) with a non-existent order code → PayOS returned `code: '101', desc: 'Mã thanh toán không tồn tại'`. Followed by ~10 `4xx` (`W api:`) responses between `04:48` and `04:49Z`.
- **~11:55–11:58 AM (`04:55–04:58Z`)**: Requests hit `POST /api/notify/member-action` with a real member (`Thông`) and a non-existent `matchId`. Queued message flushed to Slack at **11:57 AM**: `Trận Không rõ`, `Tổng đã điểm danh: 0 người`.
- **~12:00 PM (`05:00Z`)**: Request hit `POST /api/notify/member-action` with spoofed `memberName: "probe6726"`, fake `matchId`, and `action: "CANCEL_ATTEND"`, triggering an immediate red Slack alert (`probe6726 vừa HỦY điểm danh — trận Không rõ`).

### Root Causes
1. **`POST /api/notify/member-action`** (legacy route from commit `3345312`, kept open after public attendance moved to `POST /api/public/:groupId/attendance` in `8b97d57`):
   - Missing `triggerAuth.requireUser, requireTriggerStaff` (only `/notify/*` route without auth).
   - Missing `if (!matchSnap.exists)` check (defaulted `groupId` to `football-zigvy` and printed `Trận Không rõ`).
   - Trusted client-supplied `req.body.memberName` instead of Firestore `memberSnap.data().name`.
   - Did not escape `resolvedName` with `escapeSlackMrkdwn` in `CANCEL_ATTEND` Slack payload.
   - Unused by `web/src`.
2. **`POST /api/payment/cancel/:orderCode`**:
   - No authentication, no Firestore existence check before calling PayOS, leaked internal `error.message` on `500`.
   - Unused by `web/src`.
3. **`GET/POST /api/payment/verify/:orderCode`**:
   - Allowed non-integer values via `!orderCode || isNaN(orderCode)`.
   - Called PayOS even when `status === "CANCELLED"`.
   - Leaked internal `error.message` on `500` and had no rate limiting.
4. **`POST /api/create-payment-link`**, **`POST /api/teams/propose`**, **`POST /api/teams/lock`**:
   - Kept public intentionally (payers, passcode users, Slack lock links), but lacked per-IP rate limiting, strict `matchId`/`token` string checks, and constant-time comparisons (`timingSafeEqual`).
5. **Proxy IP bug caught during live verification (`cbf788f` → `d00aab4`)**:
   - Express `req.ip` returned `::ffff:169.254.169.126` (Cloud Run internal proxy IP). Without reading forwarded headers first, all users behind Firebase Hosting would share a single rate-limit bucket and logs would record the proxy IP instead of the caller's real IP.

### Changes Implemented
- **`d7d61dd`** — `server/index.js`, `web/tests/server-endpoint-auth.test.mjs`, `web/tests/server-notify-group.test.mjs`:
  - Required `triggerAuth.requireUser, requireTriggerStaff` on `POST /notify/member-action`.
  - Returned `404` when `matchId` does not exist.
  - Ignored client `req.body.memberName` (always reads `memberSnap.data().name || "Một thành viên"`).
  - Escaped `resolvedName` with `escapeSlackMrkdwn` inside `recordMemberAction` for `CANCEL_ATTEND`.
- **`059c415`** — `server/index.js`, `web/tests/server-endpoint-auth.test.mjs`, `web/tests/payos-checkout-and-verify.test.mjs`, `web/tests/payment-server.test.mjs`:
  - `POST /payment/cancel/:orderCode`: added `triggerAuth.requireUser`; checked `paymentRequests/{orderCode}` exists first (`404`); allowed only group staff or `paidByAccountUid` (`403`); rejected `PAID` (`409 ALREADY_PAID`); returned early on `CANCELLED`; capped `reason` at 200 chars; recorded `cancelledBy`; removed `details: error.message` on `500`.
  - `GET/POST /payment/verify/:orderCode`: added `verifyPaymentLimiter`, `Number.isSafeInteger(orderCode) && orderCode > 0`, early exit on `CANCELLED`, removed `details: error.message` on `500`.
  - `POST /create-payment-link`: added `paymentLinkLimiter`.
  - `POST /teams/propose`: added `teamProposeLimiter` (`10 / 15 min`), strict `matchId` validation (rejects `/`), and `crypto.timingSafeEqual` for `passcode`.
  - `POST /teams/lock`: strict `matchId`/`token` validation (rejects `/`), and `crypto.timingSafeEqual` for `token`.
  - `POST /slack/interactions`: left unchanged (no-op returning `200 ""`).
  - Added missing `triggerAuth` / limiter mocks in `payos-checkout-and-verify.test.mjs` and `payment-server.test.mjs`.
- **`cbf788f`** — `server/index.js`:
  - Raised rate limits to avoid blocking members on shared office Wi-Fi (`PayOSCheckoutDialog.tsx` polls verify every 3.5s up to 35 times per popup):
    - `verifyPaymentLimiter`: `60 → 300 / 5 min` per IP
    - `paymentLinkLimiter`: `20 → 40 / 10 min` per IP
  - Added structured `security_event` JSON logging (`type`, `status`, `method`, `path`, `ip`, `ua`, `uid`, `ts`) for `401`, `403`, `429`, and `404` on `/payment/*`, `/notify/*`, `/teams/*`, and `/platform/*` (never logs request body, tokens, or passcodes).
- **`d00aab4`** — `server/index.js`:
  - Added `getClientIp(req)` (`fastly-client-ip` → first entry of `x-forwarded-for` → `req.ip`) and wired it into both `createIpRateLimiter` and `security_event` logging.

### Verification
- `node --check server/index.js`: passed.
- `cd web && node --test tests/server-endpoint-auth.test.mjs tests/server-notify-group.test.mjs tests/payos-checkout-and-verify.test.mjs tests/payment-server.test.mjs`: **37/37 passed**.
- Deployed `firebase deploy --only functions:api` (also deployed backend changes already in `fb73338`).
- Live endpoint checks on `https://thienbun-payment.web.app/api`:
  - `POST /payment/cancel/999999` (no auth) → `401`
  - `POST /notify/member-action` (no auth) → `401`
  - `GET /payment/verify/1.5` → `400`
  - `GET /payment/verify/999999` → `404`
  - `POST /teams/propose` (wrong passcode) → `403`
  - `POST /teams/lock` (`matchId: "a/b"`) → `400`
- Live log verification (`firebase functions:log --only api`):
  ```json
  {"ts":"2026-12-31T07:42:39.557Z","method":"POST","type":"security_event","uid":null,"ip":"118.69.65.237","ua":"security-ip-verify","path":"/payment/cancel/999999","status":401}
  ```

### How to Trace the Original Incident (and Future Probes)
- Open Google Cloud Logs Explorer:
  `https://console.cloud.google.com/logs/query?project=foolball-payment`
- Filter for the **2026-12-31 11:45–12:05 GMT+7** incident:
  ```text
  resource.type="cloud_run_revision"
  resource.labels.service_name="api"
  timestamp >= "2026-12-31T04:45:00Z"
  timestamp <= "2026-12-31T05:05:00Z"
  httpRequest.requestUrl:*
  ```
  Inspect `httpRequest.remoteIp`, `httpRequest.userAgent`, `httpRequest.requestUrl`, and `httpRequest.status`.
- Filter for **future probes** (also visible via `firebase functions:log --only api`):
  ```text
  resource.type="cloud_run_revision"
  resource.labels.service_name="api"
  "security_event"
  ```

---

## Read-Only Audit of `firestore.rules` (Not Modified)

| Collection | Current rule | Risk & Note |
|------------|--------------|-------------|
| `members`, `matches`, `matches/{id}/{sub}/{doc}`, `/{path=**}/shares`, `/{path=**}/ratings` | `allow read: if true;` | Anyone can list member IDs/names (likely how `Thông`'s `memberId` was obtained) and any fields stored on `members` (e.g. `fcmToken`, `accountUid`, email/phone). |
| `groups/{gid}`, `groups/{gid}/stats/{name}`, `eloLeaderboards/{gid}`, `actionConfigs/{id}` | `allow read: if true;` | Low risk (public metadata / leaderboards). |
| `bills`, `subscriptions`, `paymentRequests`, `paymentQueue`, `slackQueue`, `notificationTokens`, `platformAccounts`, `groupSecrets`, `userRoles`, `memberInvites` | Locked (`if false` or owner/staff only) | Properly restricted. |

---

## Open Follow-Ups & Pre-Existing Notes
- **Hosting deploy sync**: Hosting currently serves `0fa781b` + `1cdd5a6`; rebuild and redeploy hosting from `main` to include `fb73338` (avatar upload & `/me` UI redesign).
- **Verify `probe6726` in Firestore**: `gcloud` was not installed on the local machine; confirm in Firebase Console that no `probe6726` member doc exists in `members` (expected to be a spoofed `req.body.memberName` only).
- **Optional `firestore.rules` tightening**: Separate private fields (`fcmToken`, `accountUid`, contact info) from public `members` docs, or move public reads behind `/api/public/:groupId/*`.
- **Optional active alerting**: Send a throttled alert to a private admin Telegram/Slack chat when one IP emits ≥5 `security_event` logs in 5 minutes.
- **Rate limiter scope**: In-memory per Cloud Function instance (zero DB cost / deps). Use Cloud Armor or Firestore counters if strict global limits across instances are needed later.
- **Pre-existing unrelated issues spotted**:
  - `web/dist/index.html` emits a duplicate `<link rel="manifest">` tag (`vite-plugin-pwa` appends a second tag after the per-group inline script).
  - `web/tests/emulator-mode.test.mjs` and `web/tests/public-pages-group.test.mjs` have 4 pre-existing unmocked-dependency failures (`firebase/storage`, `@/hooks/useGroupLinkedMember`).
