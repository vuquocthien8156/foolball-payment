# Admin UI usability refactor v1

## Goal
Make the chosen admin screens easier to use. UI only: no change to data, API calls,
permissions, money rules or routes.

## Subject and design direction
A treasurer tool for amateur sports groups. The main job on every screen is
"see what needs money attention, then do one thing".

- Keep the pink brand, dark mode and current fonts (Vietnamese support, no new packages).
- One primary action per screen, in the page header.
- Sentence case labels. No all-caps section labels.
- Settings used rarely are collapsed.
- Long forms keep the save actions visible at the bottom.
- Touch targets of at least 40px; usable at 375px wide.

## Screens (chosen by the user)
1. Admin menu shell
2. Dashboard
3. Billing: recurring, cycles and one-off, detail, history
4. Match management
5. Create / edit match
6. Platform: groups, accounts

## File map
MODIFY: `web/src/components/AdminLayout.tsx`, `web/src/pages/{Dashboard,Bills,BillDetails,BillHistory,Matches,SetupMatch,Groups,PlatformAccounts}.tsx`
CREATE: `web/src/components/admin/` (presentational pieces only)
READ: `web/tests/*`, `web/src/lib/*`, `server/scripts/seed-emulator.js`
OFF-LIMITS: `web/src/index.css`, `web/src/components/ui/*`, public pages, Members, Config,
Scoring, Live notes, the reminders tab content, `server/`.

## Gaps
- Dashboard reads members and matches of every group, and its broadcast sends no group ID.
  This is existing behaviour. Do not add a menu link; report it.

## Verify (after each screen)
Tests (baseline 282 total, 249 pass, 33 fail), `tsc` (10 errors), ESLint diff, build,
screenshots against the Firebase emulators with seeded fake data.

## Found during work

- The `admin/dashboard` route is commented out in `web/src/App.tsx`, so users cannot open the Dashboard. The page was restyled but the route stays disabled.
- Groups dialogs were checked at desktop and 375px. Long dialogs now scroll and the settlement dialog no longer overflows sideways.
- Dark mode has no switch in the app, so users cannot turn it on. It was spot-checked by adding the `dark` class; Bill detail, the recurring tab and Dashboard were not checked in dark mode.
