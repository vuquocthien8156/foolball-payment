# Settlement transfer memo v1

Date: 2026-12-24. Approved scope: "Memo and history".

## Goal

The member who paid for the field can find the same transfer in the bank
statement and in the settlement History tab, using one code and one total.

## Memo format (25 characters max, the current limit in the code)

| Case | Memo | Code source |
|---|---|---|
| 1 match | `HOAN SAN 18T12 MA A1B2C3` | first 6 characters of the match ID (same as the old memo) |
| Several matches | `HOAN SAN 3TRAN MA Q7KM2X` | hash of the sorted match IDs |

The code is always the last word.

## File map

| File | Action |
|---|---|
| `web/src/lib/settlementMemo.ts` | CREATE: memo builder and history grouping |
| `web/src/components/settlement/SettlementTransferCard.tsx` | CREATE: code, memo and total in History |
| `web/tests/settlement-transfer-memo.test.mjs` | CREATE |
| `web/tests/helpers.mjs` | MODIFY: load the new module in page tests |
| `server/lib/platformRoutes.js` | MODIFY: `batch-settle` saves, `history` returns |
| `web/src/pages/Groups.tsx` | MODIFY: settlement QR dialog and History tab only |
| `docs/plans/index.md` | MODIFY: one index line |
| `web/src/pages/Matches.tsx` | OFF-LIMITS (not approved; uses its own memo) |
| `server/lib/groupRoutes.js` | OFF-LIMITS (has other uncommitted work) |

## Data saved on each match by `batch-settle`

`payoutTransferMemo`, `payoutTransferTotal` (amount shown in the QR),
`payoutTransferCount`. All are `null` when no memo is sent.

History returns them only while `payoutNote` still contains the memo. A later
re-settle through `groupRoutes.js` replaces `payoutNote`, so stale data is hidden.

## Gap analysis

- Old records have no saved fields; History keeps showing their old note.
- "Old matches cleanup" sends no money, so it sends no memo.
- History returns at most 100 matches (default 50), so a transfer group can be
  partial. The saved total and count stay correct, and the screen says so.

## Steps

1. Write tests for the memo builder and the server fields → they fail.
2. Add the helper and server fields → tests pass.
3. Update the QR dialog and History tab → type-check and build pass.
