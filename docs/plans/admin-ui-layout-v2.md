# Admin UI layout and behaviour v2

Approved on 2026-12-24. Follows `admin-ui-usability-v1.md`, which changed styling more than layout.

## Decisions from the owner

- Phone and desktop matter equally.
- The main job on a published match is marking who paid.
- "Calculate and publish" is the usual button. "Unpublish" is for incidents only.
- Unpaid debts, schedules and templates, run billing now and PayOS check are occasional.
- A new match is filled from the default template, or from the last match when there is none.
- A new match starts with no players (they come from attendance).
- Marking paid: tapping a reason confirms.
- Dashboard stays disabled.

## Part 1: templates and auto schedule

1. Read the default template and the last match together, then apply exactly one.
2. Template select offers "Trận gần nhất" and the templates, and says which one filled the form.
3. One "Lưu mẫu" dialog: overwrite the selected template or create one, with "use as default".
   Templates keep team names and percentages, never players. Overwriting keeps the schedule.
4. Template management (default, rename, delete with confirmation) and schedules live in one dialog.
   The group schedule is one row beside the template schedules. Overlapping schedules show a warning.
5. "Run now" uses the saved day and time of that schedule. Generated matches never copy players
   from old templates.

## Part 2: dialogs

- Mark paid: reason chips confirm immediately; a typed reason keeps a confirm button.
- Mark unpaid: same fields as before.
- Attendance: picking a member adds them.
- Bill confirmation: a dialog, not a card elsewhere on the page.
- These dialogs sit at the bottom of the screen on phones. Public pages are not touched.

## Part 3: layout

| Screen | Primary | Visible | In the "..." menu |
|---|---|---|---|
| Matches header | New match | | Unpaid debts, schedules |
| Match detail, attendance open | Calculate | Attendance link, attendance | Delete |
| Match detail, calculated | Publish | Edit, attendance | Delete |
| Match detail, published | (payment list) | Payment link, edit, attendance | Unpublish, pay page, ratings, stats, poster |
| Create match | Create and open attendance | Create without attendance | |
| Edit match | Calculate and publish (Save when shares are paid) | Save | Draft calculation |
| Recurring charges | Add charge (side panel) | Edit, pause/resume | Run billing now |
| One-off and monthly | Add one-off | Whole row opens detail | |
| Bill detail | | Reminder (open bills only) | Void bill (dialog with reason) |
| Groups | New group | Settlement, copy link | Public links, edit, managers, test flag, delete |
| Accounts | New account | | Row actions as today |

Delete keeps its current condition. No control is removed, only moved or merged.
"Publish" is offered only after the bill has been calculated.

## File map

- MODIFY: `web/src/pages/{SetupMatch,Matches,Bills,BillDetails,Groups,PlatformAccounts}.tsx`,
  `web/src/components/matches/MatchScheduleModal.tsx`, `server/lib/{scheduledMatches,groupRoutes}.js`, tests
- CREATE: this file
- READ: `web/tests/helpers.mjs`
- OFF-LIMITS: public pages, money calculation, Firestore rules, Dashboard, package files

## Verify

Type check, web tests and build show no new failures against the baseline. Screens are checked at
375px and desktop width, and screenshots go to the owner before any commit or deploy.
