# Public Pages Responsive & UX Refactor (v1)

## Goal
Refactor all visible public pages under `/g/:groupId/public/*` to fix narrow fixed widths, improve mobile-to-desktop responsiveness, add consistent Back-to-Public navigation on subpages, and unify the visual design around Bún Pay's rose-pearl identity without breaking any live functionality.

## Design System
- **Palette**:
  - Brand Rose: `#FA387E` (`primary`)
  - Warm Pearl Canvas: `#FFF8FA`
  - Crisp Surface: `#FFFFFF`
  - Deep Plum Ink: `#290A14`
  - Muted Mauve: `#7A5C66`
- **Layout**:
  - Shared `PublicPageShell` with fluid mobile padding (`px-3 sm:px-6`) and responsive `max-w-5xl` container on desktop.
  - Consistent top bar: Back link to `groupPath("public")` on the left (on subpages), `PublicGroupSwitcher` + `PublicLanguageSwitcher` on the right.
  - 1-column stack on mobile, 2-column grid on `md+` where appropriate.
- **Scope**:
  - Only visible UI sections; hidden/commented blocks (`{false && ...}`, `[RATING_FLOW_DISABLED]`) are left untouched.
  - Zero changes to backend (`server/`), Firestore queries, PayOS logic, or `admin/` routes.

## Phases
1. **Phase 1 — Foundation & Portal**: Create `PublicPageShell.tsx` and refactor `PublicPortal.tsx` (Sports + Shared Bills).
2. **Phase 2 — Payment Flow**: Refactor `Pay.tsx`, `PaymentSuccess.tsx`, `PaymentCancel.tsx`.
3. **Phase 3 — Sports Subpages**: Refactor `Attendance.tsx`, `PublicRatings.tsx`, `PublicElo.tsx`, `TeamLocked.tsx`.
4. **Phase 4 — Verification**: Run `npm run build` and `npm run lint` in `web/`.
