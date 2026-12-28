# Depot cash check – progress

Brief: the owner's local prompt `depot-check-claude-code-prompt.md`. The repository is public: no
amounts, holdings or account ids here. The bridge with amounts is in the owner's local folder
`C:\FinanzApp_local\codex-queue\depot-check\bridge.md`.

**Status: live since 2026-12-28, correction applied. Open: the owner's first quantity check.**

## Data flow

- Dialog: `apps/web/src/ledger/reconcile-panel.tsx`; the suggested amount is `account.clearedCents`.
- `clearedCents` = opening balance + bookings that are not `pending` (`ledger-queries.ts`); the check
  itself uses the same rule (`bookedBalance` in `reconciliation.ts`).
- A trade writes its settlement booking as `confirmed` (`createTrade` in `trades.ts`), net of fee
  and tax.
- A transfer entered by hand starts as `pending` (`capture-form.tsx`). Only a bank line or the owner
  confirms it; between a depot and its settlement account there is no bank line for the depot side.

## Root cause

Transfers between depot and settlement account stay `pending` while their trades are `confirmed`.
The amount shown is exactly the sum of those open sides with the sign reversed, remainder zero.

- First depot (8 bookings): `38ebfec3`, `4b1290e6`, `4e92927f`, `2eeab140`, `ac45df3f`, `c7731621`,
  `568786a7`, `8d887ef7`.
- Second depot (3 bookings): `2f9f1706`, `cd0df935`, `7b4e2372`.
- Everything arose after the check of 2026-11-05, which was correct.
- Third depot: not affected today, same latent path.

| Hypothesis | Result |
| ---------- | ------ |
| H1 accumulating mismatch | partly: open transfer sides add up, amounts themselves match |
| H2 missing fees | refuted: every settlement booking equals gross, fee and tax of its trade |
| H3 changed fee handling | refuted as cause: fee is stored separately since December, the net is the same |
| H4 dividends, deliveries | refuted: dividends are reinvested in full, deliveries move no cash |
| H5 a few large items | true for the size (three open sale transfers), not a wrong booking |

Entering zero creates no balancing booking by itself: the dialog lists the open bookings to confirm;
an adjustment is written only when chosen explicitly.

## Evidence

- Failing synthetic tests: `packages/db/src/repos/depot-cash-check.test.ts` (2 tests, red on main).
- Simulation on a copy (confirming both sides): depot cash zero; all balances, net worth, depot and
  portfolio figures and forecasts unchanged. On the start page only two counters fall. The check of
  2026-11-16 on one settlement account becomes correct again.

## Open questions

- New transfers start as `pending` by the owner's decision of 2026-10-02; Phase 2 must propose an
  exception for depot and settlement account.
- Branch `feat/sync27-settlement` (F17) already books trade and transfer together as `confirmed`.

## Phase 2: proposed design

**Cause.** `createTransfer` decides: in a transfer between a depot and its own settlement account
(`referenceAccountId`) the depot side is `confirmed` at once, like the cash side of a cash transfer
today. The settlement side keeps its status, because a bank line or its own check still confirms it.
Every way of creating such a transfer uses this one place. A transfer to any other account is
unchanged. F17 (`feat/sync27-settlement`) covers the trade form.

**Check by quantity.** For a `brokerage` or `crypto` account with a settlement account:

- The dialog lists each asset held today with the app quantity and an input for the provider
  quantity (German numbers, 8 decimals, integers of 1e-8). No prices, no values.
- "Weiterer Wert beim Anbieter" adds an asset the app does not hold; the app quantity is then zero.
- All equal: check stored, confirmed bookings up to the day stamped as before. Any difference: named
  per asset, nothing stored, nothing booked.
- Cash at the depot is information only ("noch nicht investiert").
- The button "Passt" in Prüfen confirms `clearedCents` unseen; for these depots only the link to the
  dialog stays. The month close treats them as individual accounts.
- Depots without a settlement account and every other account type keep the present dialog.

**Data model (additive migration).** `account_reconciliation.kind` (`cash` by default, `units`) and
a table `account_reconciliation_unit` (check, security, provider units, app units). Old checks stay
`cash` and valid. `lastReconciledOn` needs no change. Readers that compare balances
(`reconciliationTasks`, `reconciliationChangesSince`, `month-close-reconciliation`) skip `units`; a
later change of the quantities on a checked day is reported from the stored lines instead.

**Files.** db: `schema/bookings.ts`, migration with rollback, `reconciliation.ts`, `bookings.ts`,
`inbox.ts`, `month-close-reconciliation.ts`; server: `accounts.ts`; web: `account-review.tsx`, a new
`units-check-panel.tsx`, `account-review-rows.tsx`; user stories.

**Correction (Phase 4).** An operator run confirms only the depot side of open transfers between a
depot and its settlement account (11 today), one undo group, second run finds nothing. Amounts,
settlement balances and checks do not change. The settlement side of `7b4e2372` lies before the last
check of that account and would repair it; that is a separate decision.

**Alternatives.**

- B, own table for depot checks: cleaner separation, but every reader of the last check needs both.
- C, only cause and correction, cash check stays: smallest change and no migration, but it confirms
  zero cash and says nothing about quantities.

**Risks.** A savings plan run between the look at the provider and the entry shows as a real
difference. Stamped trades ask before they are edited, as today. The migration needs a backup.

## Phase 3: built

- **Cause:** `createTransfer` confirms the depot side of a transfer with the depot's own settlement
  account; a given `reconciled` stays. The settlement side keeps its status.
- **Check:** `reconcileUnits` (`POST /api/accounts/:id/reconciliation/units`) recomputes the app
  quantities of today in the write transaction, answers 409 with the differing assets and writes
  nothing, or stores the check with its lines and stamps the confirmed bookings, one audit group.
- **One rule:** `isSettledDepot` (domain) decides everywhere: transfer, both checks, bank lock,
  month close, dialog, Prüfen. A cash check of such a depot is refused by the server as well, so an
  old open tab cannot confirm its cash.
- **Quantities:** `accountUnitsAsOf` gives the units of the "Bestände" tab without prices; a test
  compares both. The warning reads them only for depots whose latest check is a quantity check.
- **Dialog:** `units-check.tsx`. Inputs start empty; the app quantity stands next to them. Month
  close opens the same dialog; a check today covers a finished month, as before.
- **Migration 0066:** column `kind` with CHECK and table `account_reconciliation_unit`, no rebuild,
  guarded rollback.

| Evidence | Where |
| -------- | ----- |
| Cause (2 tests, red before, green now, unchanged) | `packages/db/src/repos/depot-cash-check.test.ts` |
| Check, differences, deliveries, dividends, undo and redo, warning | `packages/db/src/repos/depot-units-check.test.ts` |
| Route, month close, warning, undo | `apps/server/src/api/depot-units-check.test.ts` |
| Dialog | `apps/web/src/ledger/units-check.test.tsx`, `e2e/depot-units-check.spec.ts` |
| Migration on an older database, twice, rollback | `packages/db/src/depot-units-check-migration.test.ts` |

Creators that do not pass through `createTransfer` and keep their own status: a partial transfer in
a split booking, the assignment of a bank line as a transfer (`bookings.ts`), linking two existing
bookings or a bank line (`bank-followups.ts`), the repair branch of `importTransfer`, and the
Portfolio Performance operator import. None was changed.

## Phase 4: dry run on a local copy

The operator run stays outside the repository. It selects pending legs on a depot with a settlement
account whose other leg is that account, and confirms the depot side in one undo group.

- 11 legs: `38ebfec3`, `4b1290e6`, `4e92927f`, `2eeab140`, `ac45df3f`, `c7731621`, `568786a7`,
  `8d887ef7`, `2f9f1706`, `cd0df935`, `7b4e2372`.
- Only the confirmed cash of the two depots changes, to zero. Balances, net worth, depots, portfolio,
  locked bookings, splits, stored checks and monthly assignments are identical.
- A second run finds nothing; undo restores the previous state.
- The quantity check runs on all three depots of the copy and changes no balance.
- The copy is from 2026-12-27; the live run repeats the dry run on the current data first.

## Phase 5: release and correction

- 2026-12-28: released as pull request 1505 with migration 0066. The backup was restored and
  migrated locally before the release; all balances were identical before and after it.
- 2026-12-28: after the owner's approval the 11 legs were confirmed in production, in one undo group.
  Only the confirmed cash of the two depots changed, to zero. A second run finds nothing.
- No depot was marked as checked; the owner does the first quantity check.
