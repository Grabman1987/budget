# PROGRESS – Reconciliation, transfers from imports, open invoices

Checkpoint file for the reconciliation brief (owner brief of 05.12.2026). Public repo: no real
amounts, names, IBANs or account numbers here. Real values live only in the owner's local review
document.

## Status

- Phase: **1 – built and released (train #1418), waiting at STOPP 2** (owner demo on real rows).
- Next action: owner tries the Phase 1 flows on the phone; then Phase 2 (duplicates, planned
  payments with deviation, payee alias, duplicate report → STOPP 3).

### Phase 1 – delivered

- Shared matching engine `packages/domain/src/matching/` (amount ± tolerance, date ± window,
  account / counter-account); defaults ±7 days, tolerance configurable (#1413).
- Imported bank booking → transfer: `POST /api/bookings/:id/transfer`, optional fee split, card
  settlement, accounts selectable in the review picker, “always book like this” rule (#1417).
- Review list: whole booking editable in the row, single confirm check at the far right, row click
  opens the booking dialog, “Zu verteilen” for inflows, account search (#1422).
- Write recovery in review: per-row pending state, request timeouts, readable queue panel
  (#1415, #1421).
- Search recall: per-word search over payee, contact, memo and bank text, load more (#1420).
- No migration; existing bookings unchanged.

### Phase 1 – still open

- The existing ad-hoc matchers do not use the shared engine yet (moves to Phase 2).
- Root cause of the “cannot save” report on the phone is unproven; three plausible causes are
  covered, confirmation on the owner's device is pending.

## Phase 0 – findings (code only, main 73f2770)

### Data model

- `booking` (packages/db/src/schema/bookings.ts): signed `amount_cents`, `status`
  (pending|confirmed|reconciled), `source` (manual|bank|import|migration|system), `transfer_id`,
  `import_key` (`bank-sync:<dedupeKey>`), `bank_raw_text`, `bank_raw_payee`, `bank_source_id`, FX
  columns (all-or-none). Unique (account_id, import_key) incl. soft-deleted rows.
- `booking_split`: category, amount, `contact_id`, `purpose_category_id`, `income_type_id`,
  `transfer_id` (contact and transfer exclusive).
- `transfer`: id only. Legs share `transfer_id` on booking or split. `transferAccountId` is an
  input/action field only (SplitInput, assignment-rule action).
- Bank import: `bank_sync_consent`, `bank_sync_account` (link source → app account, balance),
  `bank_sync_candidate` (+ `inbox_item` ref_type `bank-sync-candidate`), `bank_payee_cleanup`,
  `bank_payee_alias`, `assignment_rule` (match_json/action_json).
- Planned payments: `expected_payment` (`amount_tolerance_cents` default 0, `date_window_days`
  default 3, rhythm …), `expected_payment_version` (amount, amount_max), `expected_occurrence`
  (status expected|received|deviating|missed|skipped, booking_id).

### Why an imported bank booking cannot become a transfer

- UI: `EDIT_KINDS = KINDS.slice(0, 2)` in apps/web/src/ledger/capture-form.tsx (edit dialog offers
  Ausgabe/Einnahme only). Prüfen row for imported bookings (apps/web/src/inbox/bank-booking-row.tsx)
  only sends a category patch; a transfer only via the card-settlement proposal
  (`suggestion.transfer`, #1319) or a rule in the "Weitere Aktionen" menu.
- Model: `updateBooking` cannot create a transfer (BookingPatch has no transferId; splits with
  `transferAccountId` refused, bookings.ts ~1059). The conversion function exists:
  `markBankBookingTransfer(db, id, targetAccountId, categoryId, ctx, counterpartId?)`
  (bookings.ts ~1292) – keeps the booking, links a unique counter-leg on the target account (same
  date and amount) or creates one (`importKey bank-transfer:<id>`). Only reachable through stored
  rules (`applyBookingAssignment`), bank-sync candidate confirm and the operator tool. **Root cause:
  no owner endpoint/UI with a free target account for an already imported booking.** #1410 added the
  choice only for open bank candidates (bank-candidate-row.tsx).
- `POST /api/bookings/link-transfer` (`linkBookings`, bank-followups.ts ~485) links two existing
  bookings: opposite amounts, ≤ 5 days, no contact/transfer splits.

### Fee transfers

- Not possible: `assertTransfer` (invariants.ts ~320) requires two legs with `a + b === 0`, ≤ 5
  days. A leg can be a split (SplitInput.transferAccountId → counter booking with the opposite
  amount), so "booking −X = transfer split −(X−fee) + fee split −fee" fits the invariant, but this
  exists only at create time, not for imports or edits.

### Matchers today (no shared engine)

| Matcher | Where | Rule |
| --- | --- | --- |
| `bankMatches`, `withinBankWindow` | packages/domain/src/bank-sync.ts | exact amount, same account, ±5 days (`BANK_MATCH_DAYS`) |
| `matchBankLines` | same | auto-link only if unique, ±4 days (`BANK_AUTO_LINK_DAYS`) |
| `mergeTargets`, `unlinkedBankTargets`, `transferTargets`, `candidateMatches`, `bankBookingMatches` | packages/db/src/repos/bank-followups.ts | manual only, exact amount, ±5 days; transfer legs opposite amount |
| `canLinkTransfer`, `assertTransfer` | domain bank-sync.ts, invariants.ts | opposite amount, ≤ 5 days |
| Expected payments `candidateFits`, `rank`, `statusOf`, `assignMatches`, `settleMatches`, `matchOccurrences` | packages/domain/src/schedule/occurrences.ts, packages/db/src/repos/expected.ts | window `date_window_days`, amount range + tolerance → received/deviating; missed after window |
| Card settlement `cardSettlementSuggestion` | packages/db/src/repos/inbox.ts / assignment-rules.ts | known counterparty, 7 days |
| Assignment rules, `inbox-learn:`, `auto-learn:`, `recurringTransferTarget`, `own-account:` | packages/db/src/repos/assignment-rules.ts | alias/payee/regex/amount/account/direction |
| Payee `suggestedBankPayee`, category `suggestedBookingCategory` | assignment-rules.ts, booking-category-suggestion.ts | cleanup → alias → name → prefix; payee default → most frequent (365 d) |

A manual booking and a later bank import 6 days apart are not merged because every bank matcher uses
±5 days and exact amounts.

### Planned payments with deviation

- Missed: `matchOccurrences` (expected.ts ~1100) after `due + date_window_days` when unlinked.
- `linkOccurrence` links any booking (status received/deviating); `acknowledgeIncomeReceipt` only for
  income in the same month. No "plan + rest" split, no "replaced by" proposal.

### Bank sync, cards, Trade Republic, FX, reminders

- Bank sync (apps/server/src/bank-sync/*: `enable-banking.ts`, `service.ts` `BankSync`) is generic
  per linked source; no card-specific code. Only booked rows are posted; pending rows stay
  candidates; other currencies go to a manual inbox item. Live: only the giro (and one more source)
  is linked – **no card source is linked**, so the card account has no import (not a broken import).
- Trade Republic: no owner import; only the PP migration path (packages/import-pp/src/traderepublic.ts)
  and broker-confirmation intake.
- FX: booking FX columns + ECB rates exist; no matcher converts.
- Reminders: no push; pull-based Heute/Prüfen items (`attention-model.ts`, inbox items,
  `occurrencesBetween` for the 14-day list).

### Prüfen "category chosen but not saved" (iPhone) – hypotheses, not yet proven

1. A pending patch never settles (`navigator.locks` in queue-store.ts + `fetch` without timeout in
   api/http.ts) → `confirming` disables every row.
2. Write silently queued (`submitCapture` returns null when `navigator.onLine` is false or an older
   queue entry exists) → toast "Änderung auf diesem Gerät gespeichert …", row unchanged.
3. Picking a category does not save; a second tap on the pill is needed and nothing says so.
Server accepts the same patch (dry run on live data, rolled back). Needs the owner's observation.

### Test stack

Vitest (jsdom opt-in), Playwright projects desktop/mobile/webkit-iphone, E2E servers with software
passkey (`e2e/bootstrap.ts`), sample seed (`scripts/db-seed.ts`), CI `.github/workflows/ci.yml`
(quick lane on PRs, `ci:full` label for the full lane incl. visual).

## Plan (for STOPP 1)

See the owner's local review document for the full plan with effort and risks.

## Changelog

- 05.12.2026: Phase 0 inventory.
- 07.12.2026: Phase 1 released with train #1418.
