# Member Avatar Upload & Cross-Page Display Plan (v1)

## Goal
Allow group admins/staff to upload a member avatar directly by clicking the member's circular avatar on `/g/:groupSlug/admin/members` (`Members.tsx`), crop/compress it to minimize Firebase Storage usage (\$0 cost), and display the circular avatar cleanly across all member-facing pages (admin & public, including Attendance, Pay, ELO Leaderboard, Public Ratings, Matches, and Members) at appropriate sizes.

---

## Cost-Saving & Image Alignment Strategy (\$0 Target)

1. **Client-Side Center-Crop & Resize (No Extra npm Packages):**
   - Use native browser `<canvas>` (`createImageBitmap` / `HTMLImageElement`) to:
     - **Center-crop to 1:1 square** (`min(width, height)`) so any portrait or landscape photo fits a circular frame without distortion.
     - **Resize to `256 × 256` px** (sharp on Retina/mobile for 32px–80px avatars, tiny file size).
     - **Encode as `image/webp`** (quality `0.8`, ~25–60 KB/file), with automatic fallback to `image/jpeg` if `canvas.toBlob` returns non-WebP.
   - 50 members × ~50 KB = **~2.5 MB total** (< 0.1% of Firebase Storage's 5 GB free quota).
2. **Overwrite Fixed Path (No Orphan Files):**
   - Always upload to `groups/{groupId}/avatars/{memberId}` (no random UUID or timestamp in the storage path). Updating an avatar overwrites the previous file automatically.
3. **Aggressive Browser Caching + Cache-Busting Query:**
   - Set `cacheControl: "public, max-age=31536000"` in `uploadBytes` metadata so browsers cache avatars for 1 year (minimizes egress/download operations).
   - Store `avatarUrl` in Firestore `members/{memberId}` with `&v={Date.now()}` (or `avatarUpdatedAt`) so when an admin replaces a photo, users immediately see the new avatar.
4. **Strict `storage.rules`:**
   - Allow `read: if true` (public avatars).
   - Allow `write` only when `request.auth != null`, `request.resource.size <= 512 * 1024` (512 KB max), and `request.resource.contentType.matches('image/.*')`.
   - Note: Cross-service Firestore role checks are not native in `storage.rules`; keeping `request.auth != null` + 512 KB + `image/*` + client-side `isStaff` UI guard is standard and safe.
5. **Perfect Circle Rendering:**
   - Add `object-cover` to `AvatarImage` in `web/src/components/ui/avatar.tsx` (currently only `aspect-square h-full w-full`).
   - Create a reusable `<MemberAvatar />` component wrapping `Avatar` + `AvatarImage` + `AvatarFallback` with size variants (`xs`, `sm`, `md`, `lg`, `xl`) so every page renders crisp circles with automatic initial-letter fallback when `avatarUrl` is missing or fails to load.

---

## File Map

### CREATE
- `storage.rules` — Firebase Storage security rules for `groups/{groupId}/avatars/{memberId}` (public read, auth write, `image/*`, max 512 KB).
- `web/src/lib/avatar.ts` — `processAvatarFile(file): Promise<Blob>` (1:1 center-crop, 256×256 resize, WebP/JPEG compression) + `uploadMemberAvatar(groupId, memberId, file): Promise<string>`.
- `web/src/components/MemberAvatar.tsx` — Reusable circular avatar component with size presets (`xs` 24px, `sm` 32px, `md` 36px/40px, `lg` 44px/48px, `xl` 64px) and `object-cover` + initial fallback.

### MODIFY
- `firebase.json` — Add `"storage": { "rules": "storage.rules" }`.
- `web/src/lib/firebase.ts` — Import `getStorage` from `firebase/storage` and export `storage`.
- `web/src/components/ui/avatar.tsx` — Add `object-cover` to `AvatarImage`.
- `web/src/pages/Members.tsx` —
  - Add `avatarUrl?: string` to `Member` interface and load it.
  - Make member row avatar clickable (`e.stopPropagation()` so it does not open the details dialog) with a subtle camera/upload overlay on hover/focus, hidden `<input type="file" accept="image/*" />`, loading spinner while uploading, and toast feedback.
  - Also allow clicking/uploading avatar inside the Member Details dialog (`lg`/`xl` size).
- `web/src/components/elo/EloLeaderboardCard.tsx` — Replace initial-only circles (Top 3 podium `lg`/`md` & selected member dialog `lg`) with `<MemberAvatar />` using `avatarUrl`.
- `web/src/pages/PublicElo.tsx` — Replace initial-only circles (leaderboard rows `md` & selected member dialog `lg`) with `<MemberAvatar />` using `avatarUrl`.
- `web/src/pages/Attendance.tsx` — Add `avatarUrl?: string` to `Member` interface, load `avatarUrl` from Firestore `members`, and render `<MemberAvatar />`:
  - Card view (public attendance check-in grid): `lg` (44–48px) centered above/beside member name.
  - Team/list rows: `sm` (28–32px) next to member name.
- `web/src/pages/Pay.tsx` — Add `avatarUrl?: string` to `Member` interface, load `avatarUrl` from Firestore `members`, and render `<MemberAvatar size="xs" | "sm" />`:
  - Member selector list / payer display / payment cards where member names appear.
- `web/src/pages/Matches.tsx` — Add `avatarUrl?: string` to `Member` interface (and share/entry mapping if applicable) and render `<MemberAvatar size="sm" />` next to member names in match share lists.
- `web/src/pages/PublicRatings.tsx` — Add `avatarUrl?: string` to `Member` interface and render `<MemberAvatar size="sm" />` next to player names in ratings/teams.

### OFF-LIMITS
- `server/` (no backend changes needed; uploads go directly from client to Firebase Storage and save `avatarUrl` to Firestore).
- `firestore.rules` (already allows `isStaff` to update `members/{id}`).
- `web/package.json` (no new dependencies).

---

## Step-by-Step Execution Plan

1. **Firebase Storage Setup (`firebase.json`, `storage.rules`, `web/src/lib/firebase.ts`)**
   - Create `storage.rules` with public read, authenticated write, `image/*`, max 512 KB.
   - Add `"storage": { "rules": "storage.rules" }` to `firebase.json`.
   - Export `storage = getStorage(app)` in `web/src/lib/firebase.ts` (connect emulator if `useEmulators` is needed, or keep standard `getStorage(app)`).
   - *Verify:* `npx tsc --noEmit` in `web/` passes.

2. **Avatar Processing & Upload Helper (`web/src/lib/avatar.ts`)**
   - Implement `processAvatarFile(file: File): Promise<{ blob: Blob; contentType: string }>`:
     - Validate `file.type.startsWith("image/")`.
     - Decode image, compute square center-crop `(sx, sy, side, side)`, draw onto `256×256` canvas, export `image/webp` at quality `0.8` (fallback `image/jpeg`).
   - Implement `uploadMemberAvatar(groupId: string, memberId: string, file: File): Promise<string>`:
     - Upload to `ref(storage, \`groups/${groupId}/avatars/${memberId}\`)` with `cacheControl: "public, max-age=31536000"` and `contentType`.
     - Return `getDownloadURL` + cache-busting `&v=${Date.now()}` (or `?v=${Date.now()}` depending on URL query).
   - *Verify:* Type-check passes.

3. **Shared `<MemberAvatar />` Component (`web/src/components/ui/avatar.tsx`, `web/src/components/MemberAvatar.tsx`)**
   - Add `object-cover` to `AvatarImage` in `avatar.tsx`.
   - Create `MemberAvatar` accepting `name`, `avatarUrl`, `size` (`xs` | `sm` | `md` | `lg` | `xl`), `className`, `fallbackClassName`.
   - *Verify:* Type-check passes.

4. **Click-to-Upload on Admin Members (`web/src/pages/Members.tsx`)**
   - Add `avatarUrl?: string` to `Member` interface and Firestore mapping.
   - Replace static initial circle in member row with `<MemberAvatar />` wrapped in a `<button>` (or clickable wrapper with `e.stopPropagation()`) + camera badge + loading state, triggering a shared or per-row `<input type="file" accept="image/*" />`.
   - On file select: process & upload → `updateDoc(doc(db, "members", member.id), { avatarUrl })` → update local state immediately → show success/error toast.
   - Also show `<MemberAvatar size="lg" />` in the Member Details dialog (with click-to-upload for staff).
   - *Verify:* Type-check passes.

5. **Cross-Page Avatar Display (`EloLeaderboardCard.tsx`, `PublicElo.tsx`, `Attendance.tsx`, `Pay.tsx`, `Matches.tsx`, `PublicRatings.tsx`)**
   - Update each page to map `avatarUrl: data.avatarUrl` when reading `members` and render `<MemberAvatar />` with appropriate size (`xs`/`sm` for compact rows & Pay selector, `md` for leaderboard rows, `lg` for Attendance check-in cards & podium/dialogs).
   - *Verify:* `npm run lint` and `npm run build` in `web/` pass cleanly.

6. **Deploy & Git Ship**
   - Deploy Storage rules + Hosting: `firebase deploy --only storage,hosting` (note: if Firebase Storage hasn't been initialized in Firebase Console yet, `firebase deploy --only storage` will report whether bucket setup is needed in Console).
   - Commit and push changes to git.

---

## Gap Analysis & Edge Cases
- **Firebase Storage not yet enabled in Console:** `firebase deploy --only storage` requires the default Storage bucket to be initialized once in Firebase Console (`Storage -> Get Started`). If not initialized, CLI will return an error; user can click "Get Started" in Console and re-run deploy.
- **Non-square images & mobile photos:** Center-cropping to 1:1 on `<canvas>` + `object-cover` on `AvatarImage` guarantees no stretching or oval distortion.
- **Click conflict in `Members.tsx`:** The member row `div` has `onClick={() => setDetailsMember(member)}`. The avatar upload button must call `e.stopPropagation()` so clicking the avatar opens the file picker instead of the details modal.
- **Broken/offline image URLs:** `AvatarImage` from Radix UI automatically falls back to `AvatarFallback` (first letter of `member.name`) if the image fails to load.
- **Token/Quota efficiency:** Using one shared `MemberAvatar` component and one `avatar.ts` helper avoids duplicating upload/crop/UI code across 7+ files.
