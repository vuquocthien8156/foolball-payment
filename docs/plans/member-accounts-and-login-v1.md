# Member Accounts, Unified Login, Invite Links & Self-Service Profile Plan (v1)

## 1. Status & Finalized Decisions (Rev 2)

- **Status**: Approved — executing Phase 1 → Phase 4 with full verification before deploy.
- **Account model**: `platformAccounts` is the single source of truth for **all** users (`owner` | `user` | `member`). Every `members/{id}` doc is a per-group profile linked to an account via `accountUid`.
- **Unified login**: One `/login` page (`/platform/login` redirects to `/login`).
  - Input without `@` maps to internal Firebase Auth email `${username}@acct.bunpay.local`.
  - Input with `@` signs in with real email directly (preserves existing Owner/Manager accounts).
- **Password policy**:
  - No public self-registration, no "Forgot Password", no self password change after activation.
  - Admin/Manager-created accounts & resets generate a **random 8-character temp password** (readable alphabet, excluding `0/O/1/l/I`), returned **once** (never stored in plaintext) with `mustChangePassword: true`.
  - On first login (or after reset), user is locked into `/first-password` until they set a new password (≥ 8 chars).
- **Invite links (A1)**:
  - In addition to direct create/link in the Member UI, Managers can generate a **one-time invite link** (`/invite/:token`, SHA-256 hashed in `memberInvites/{hash}`, TTL 7 days).
  - Member opens the link → either **creates a new account** (chooses username + password, immediately active with `mustChangePassword: false`) OR **links their currently signed-in account** if they already have one from another group.
  - Atomic transaction enforces: token unused + unexpired + member still unlinked + `accountUid` not already linked to another member in the same `groupId`.
- **Username & Profile (A6)**:
  - Users can change their own `username` (`^[a-z0-9._-]{3,30}$`), enforced atomically via `usernames/{username}` lock docs.
  - Default display name & avatar come from `platformAccounts`; members may set per-group `nickname` / `avatarUrl` overrides in `/me`.
- **Payout bank account (A5)**:
  - Role `member` **can** configure their own refund/payout bank account (`payout`) at `/me` (for match/bill fronting reimbursements).
- **Delegated account management**:
  - Group Managers create, link, invite, unlink, and reset passwords for `role: "member"` accounts inside their group's Member Management UI (`MemberAccountSection.tsx`, shared by both **Create** and **Edit** Member forms).
  - `/platform/accounts` stays scoped to `owner` (defaults to `owner`/`user` filter, with toggle to view `member`).
- **No migration script / no auto-clustering**: Existing members are linked/invited directly through the Member UI.
- **Reuse existing public pages + gradual rollout (A3)**:
  - Keep existing UI in `Attendance.tsx`, `Pay.tsx`, `PublicPortal.tsx`. Login identifies **who** is acting and defaults the selected member from the authenticated account (replacing `localStorage` identity).
  - **Attendance on behalf**: **Allowed** for logged-in users because the backend now records `actorAccountUid` + `actorMemberId` accurately.
  - Rollout flag per group (`requireLoginForActions`, default `false` until group is ready): enforces login gradually without breaking unlinked members.
- **Public vs Login-required**:
  - **Public**: ELO leaderboard (`/public/elo`), Ratings (`/public/ratings`), Locked Teams (`/public/team-locked`), payment callbacks (`/public/payment-success`, `/public/payment-cancel`), PWA manifest, PayOS & Telegram webhooks, invite link validation/accept (`/invite/:token`).
  - **Login-required**: `/me`, account/member self-edits, password change, `/api/me/*`, PayOS checkout & attendance when group's `requireLoginForActions` flag is enabled.

---

## 2. Data Model

| Collection | Purpose | Key fields |
|---|---|---|
| `platformAccounts/{uid}` | Single account record for all roles | `username`, `displayName`, `avatarUrl?`, `phone?`, `email?`, `role: "owner" \| "user" \| "member"`, `status: "active" \| "disabled"`, `mustChangePassword: boolean`, `passwordResetAt?`, `payout?` |
| `usernames/{username}` | Unique username lock (Admin SDK only) | `{ uid }` |
| `memberInvites/{tokenHash}` | One-time invite links (Admin SDK only) | `groupId`, `memberId`, `createdBy`, `state: "pending" \| "used" \| "revoked"`, `expiresAt`, `usedByUid?`, `usedAt?` |
| `members/{memberId}` | Per-group participation profile linked to an account | `groupId`, `accountUid?` (**max 1 member per `accountUid` within a `groupId`**), `name`, `nickname?`, `avatarUrl?`, `inactive?`, sports flags |
| `groupMembers/{gid}_{uid}` | Group management permissions only | `groupId`, `uid`, `role: "manager" \| "admin"`, `tabs` (decoupled from `members.accountUid`) |
| `paymentRequests/{orderCode}` | Dual-audit payment tracking | Adds `paidByAccountUid?`, `paidByMemberId?`, `paidByName?` alongside `memberId` / `memberIds` |

---

## 3. Pay-on-Behalf & Account Payment History (A2 + A4)

- **Shared Bills pay-on-behalf (Phương án A)**:
  - On the group page, logged-in members see open bills & unpaid allocations (name + amount only — no phone/email/bank) and can select 1 member, multiple members, or **"Pay all"**.
  - `POST /api/create-payment-link` removes the single-`memberId` restriction for `billAllocations` (all allocations must belong to the same `groupId` and be `unpaid`).
  - PayOS webhook / verify writes each `paymentEvent` with the **allocation's own `memberId`** (debt beneficiary) **and** `paidByAccountUid` / `paidByMemberId` / `paidByName` (actual payer).
- **Sports pay-on-behalf**:
  - Preserves existing `isGroupPayment` (`sharePaths` + `memberIds`).
  - Records `paidByAccountUid` / `paidByMemberId` / `paidByName` on `paymentRequests` and each settled share's `paidByName` / `paymentHistory`.
- **Dual-audit payment history (A4)**:
  - `GET /api/me/payment-history` aggregates across all groups by `accountUid`:
    - **Tự trả** (`memberId` is caller & payer is caller or manual/untracked)
    - **Trả hộ** (`paidByAccountUid === req.uid` & `memberId` is someone else)
    - **Được trả hộ** (`memberId` is caller & `paidByAccountUid` is someone else)
  - `GET /api/public/:groupId/member-payment-history` adds `paidByAccountUid`, `paidByMemberId`, `paidByName`, and `isPaidOnBehalf` flag so existing `MemberPaymentHistory` displays clear badges.
  - `/me/bills` defaults to showing the caller's own bill allocations (with "Được trả hộ bởi ..." badge if someone else paid).

---

## 4. Phased Execution Plan (`step → verify`)

1. **Phase 1 — Backend auth, accounts & invites**
   - `server/lib/auth.js`: add `requireAccount`, `requireStaff` (blocks `role: "member"`), `requirePasswordChanged`, `optionalUser`.
   - `server/lib/accountService.js`: temp password generator, username validation/transactions, create/link/unlink/reset account, invite token create/inspect/accept.
   - `server/lib/accountRoutes.js`: `/api/me`, `/api/me/first-password`, `/api/me/groups`, `/api/me/members/:memberId`, `/api/me/debts`, `/api/me/bills`, `/api/me/payment-history`, `/api/me/payout`, public `/api/invites/:token` (GET info, POST accept).
   - `server/lib/platformRoutes.js`: switch staff routes to `requireStaff`.
   - `server/lib/groupRoutes.js`: Manager endpoints (`member-accounts`, `accounts-search`, `create-account`, `link-account`, `unlink-account`, `reset-password`, `invite`, `settings/access` for `requireLoginForActions`).
2. **Phase 2 — Pay-on-behalf, attendance audit & history APIs**
   - `server/index.js`: mount `accountRoutes`; support multi-member `billAllocations` + `paidByAccountUid` / `paidByMemberId` in `/create-payment-link`, webhook & verify handlers; optional auth check when `requireLoginForActions` is enabled.
   - `server/lib/publicRoutes.js`: record `actorAccountUid` / `actorMemberId` / `actorName` on attendance (allow on-behalf); add `optionalUser` enforcement when `requireLoginForActions` is enabled; return `paidBy*` metadata in `member-payment-history`; include `requireLoginForActions` in group payload.
3. **Phase 3 — Frontend Auth, Invite & `/me` Portal**
   - `web/src/hooks/usePlatformAccount.ts`: support `role: "member"`, `username`, `mustChangePassword`, `avatarUrl`, `phone`.
   - `web/src/pages/Login.tsx` + `PlatformLogin.tsx`: unified username/email login, route `mustChangePassword` → `/first-password`, `owner`/`user` → `/platform`, `member` → `/me` (or single group).
   - `web/src/pages/FirstPassword.tsx`, `web/src/pages/InviteAccept.tsx`, `web/src/pages/MemberHome.tsx` (`/me`).
   - `web/src/App.tsx`: add routes & guards (`AccountRoute`, `FirstPasswordRoute`, `PlatformRoute` restricted to `owner`/`user`).
   - `web/src/components/PublicGroupSwitcher.tsx` & `PublicPageShell.tsx`: use `/api/me/groups` when signed in + quick links to `/me` & logout.
   - Existing `Attendance.tsx`, `Pay.tsx`, `PublicPortal.tsx`: default selected member from logged-in account (fallback to `localStorage` when signed out), allow multi-member pay-on-behalf in `PublicPortal.tsx` ("Trả hộ tất cả"), and show pay-on-behalf badges in `MemberPaymentHistory.tsx`.
4. **Phase 4 — Shared Account Section in Member Forms**
   - `web/src/components/MemberAccountSection.tsx`: shared form for Create & Edit (Create account + random 8-char temp password popup, Link existing account search, Generate 1-time invite link, Reset password, Unlink).
   - Integrate into `web/src/pages/Members.tsx` & `web/src/pages/SharedBillMembers.tsx`.
   - `web/src/pages/PlatformAccounts.tsx`: default filter to `owner`/`user`, add toggle to view `member`.
5. **Phase 5 — Firestore Rules, Unit Tests & Verification**
   - `firestore.rules`: lock `usernames/{u}` and `memberInvites/{h}` (`allow read, write: if false`).
   - Comprehensive unit tests (`server/tests/member-accounts.test.js` or `web/tests/member-accounts.test.mjs`) covering auth guards, username transactions, invites, delegated manager bounds, multi-member `shared_bills` checkout, and dual-audit payment history.
   - Run full existing test suite (`node --test web/tests/*.test.mjs`) + `cd web && npm run build`.

---

## 5. File Map Contract

- **CREATE**:
  - `server/lib/accountService.js`
  - `server/lib/accountRoutes.js`
  - `web/src/pages/FirstPassword.tsx`
  - `web/src/pages/InviteAccept.tsx`
  - `web/src/pages/MemberHome.tsx`
  - `web/src/components/MemberAccountSection.tsx`
  - `web/tests/member-accounts.test.mjs`
- **MODIFY**:
  - `docs/plans/index.md`
  - `firestore.rules`
  - `server/lib/auth.js`
  - `server/lib/platformRoutes.js`
  - `server/lib/groupRoutes.js`
  - `server/lib/publicRoutes.js`
  - `server/index.js`
  - `web/src/App.tsx`
  - `web/src/hooks/usePlatformAccount.ts`
  - `web/src/pages/Login.tsx`
  - `web/src/pages/PlatformLogin.tsx`
  - `web/src/pages/PlatformAccounts.tsx`
  - `web/src/pages/Members.tsx`
  - `web/src/pages/SharedBillMembers.tsx`
  - `web/src/pages/Attendance.tsx`
  - `web/src/pages/Pay.tsx`
  - `web/src/pages/PublicPortal.tsx`
  - `web/src/components/PublicGroupSwitcher.tsx`
  - `web/src/components/PublicPageShell.tsx`
  - `web/src/components/MemberPaymentHistory.tsx`
- **OFF-LIMITS**:
  - `/api/payos-webhook` signature verification logic, `/api/telegram/webhook`, `server/lib/elo.js`, `server/lib/scheduledMatches.js`, `server/lib/scheduledBills.js`
