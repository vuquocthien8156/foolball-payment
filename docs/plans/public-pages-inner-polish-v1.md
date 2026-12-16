# Public Pages Inner Layout & Entry Pages Polish (v1)

## Goal
Refine the internal responsive layouts of the live public pages (`Pay`, `Attendance`, `PublicRatings`, `PublicElo`) and align the non-admin entry pages (`Login`, `PlatformLogin`, `NotFound`) with the same clean rose-pearl design system, without changing any business logic or API calls.

## Scope & Phases
1. **Phase 1 — `Pay.tsx` Inner Layout**:
   - Keep `max-w-4xl` shell.
   - Use a clean responsive 2-column layout on `lg+` (member/match selection on left, payment summary + action button on right) or well-proportioned `max-w-2xl` card sections so desktop doesn't look overly stretched, while keeping mobile 1-column.
2. **Phase 2 — `Attendance.tsx`, `PublicRatings.tsx`, `PublicElo.tsx` Inner Layouts**:
   - Ensure tables/tabs/team grids adapt cleanly on mobile (`< 640px`) and desktop (`md`/`lg`) with no cramped columns or horizontal overflow.
3. **Phase 3 — Entry Pages (`Login.tsx`, `PlatformLogin.tsx`, `NotFound.tsx`)**:
   - Unify background (`#FFF8FA` rose-pearl), responsive card padding, and clean Back/Home navigation.
4. **Phase 4 — Verification**:
   - Run `npx tsc --noEmit`, `npm run build`, and `npx eslint` on all touched files.
