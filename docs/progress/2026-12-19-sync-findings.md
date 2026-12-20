# Sync findings 2026-12-19 – progress

Findings from the owner's monthly sync on 2026-12-19. This file tracks each finding: status, root
cause with evidence, fix, test, commit. The repository is public, so it holds no real amounts,
account, payee or person names; those stay in the owner's private notes.

Phase 0 (reproduce, classify, no code change) is complete. Work stops at each STOP until the owner
decides.

Evidence sources: a read-only local copy of the production database taken on 2026-12-19 (never in
the repository), a static read of the code, and a throwaway browser probe against an isolated test
ledger with invented data.

## Overview

| ID  | Finding                                              | Class                    | Status after phase 0                    |
| --- | ---------------------------------------------------- | ------------------------ | --------------------------------------- |
| F1  | Sidebar and account page show different balances     | Bug (display) + data gap | reproduced (one sub-case not)           |
| F2  | Reconcile compares confirmed bookings only           | UX friction              | reproduced                              |
| F3  | No bulk confirm up to a cutoff                       | Feature gap              | reproduced (a generic bulk exists)      |
| F4  | Adjustment cannot use "Zu verteilen" as an expense   | Policy / feature gap     | reproduced                              |
| F5  | Imported bank rows arrive without payee and category | Feature gap + bug        | reproduced                              |
| F6  | Transfers between own accounts are not recognised    | Feature gap              | reproduced                              |
| F7  | Pending card rows missing, manual sync hard to find  | Feature gap + friction   | reproduced                              |
| F8  | Open invoice with partial refunds                    | Feature gap              | confirmed absent                        |
| F9  | Contact repayment: wording and contact balance       | Bug (wording) + gap      | wording reproduced, balance case not    |
| F10 | Payee validation only on save; 50/50 sets no payee   | UX friction              | reproduced                              |
| F11 | Category field appends typed text to the prefill     | Bug                      | reproduced                              |
| F12 | Ctrl+A in the payee field inserts a letter           | Bug                      | not reproduced                          |
| F13 | Dropped characters in the note                       | Bug                      | not reproduced                          |
| F14 | Keyboard-first entry (tab order, save and new)       | UX friction              | reproduced                              |
| D1  | Missing fuel booking                                 | Data gap                 | already present in the copy             |
| D2  | Cash wallet balance differs from the old tool        | Data gap                 | reproduced, needs a cash count          |
| D3  | Fuel card balance differs from the old tool          | Data gap                 | reproduced, explained by discount lines |

## F1 Balances differ between sidebar and account page

- **Evidence.** Both views read `GET /api/accounts` (`accountList` in `apps/server/src/api/accounts.ts`,
  `accountSummaries` in `packages/db/src/repos/ledger-queries.ts`). The account header shows the
  account's own value (`accountValueEur`, `apps/web/src/ledger/labels.ts`). The sidebar
  (`apps/web/src/shell/account-tree.tsx` → `treeValues`, `apps/web/src/ledger/tree-values.ts`) adds
  the cash of every open depot or crypto account to its settlement account
  (`referenceAccountId`). On the copy the settlement account's own balance equals the bank's figure;
  the sidebar figure equals that balance plus the depot's cash, to the cent.
- **Root cause 1 (display).** Two views use the same name for two different quantities: "this
  account" and "this account plus the cash of its depot".
- **Root cause 2 (data).** The depot's cash is negative because the latest month holds only the
  transfer legs (savings plans, round-ups, sale proceeds) and none of the trades they belong to. In
  the month before, every transfer has its trade and the depot's cash nets to zero.
- **Sub-case fuel card.** Sidebar and header differed by exactly the last manually added, back-dated
  booking. Both read the same sum, so this is either a stale header after saving or two readings at
  different times. **Not reproduced**; steps to try: open the account page, add a back-dated
  booking, compare header and sidebar without reloading.
- **Proposed fix (phase 1).** One balance per account everywhere (header, sidebar, forecast input)
  from one function, tested for every account type; the depot's cash is shown on the depot or the
  platform row, never silently inside another account. Missing trades as a dry-run diff.

## F2 Reconcile compares confirmed bookings only

- **Evidence.** `bookedBalance` in `packages/db/src/repos/reconciliation.ts` sums `confirmed` and
  `reconciled` up to the check date. `previewReconciliation` reports pending bookings separately.
  On the copy the card's confirmed part plus its pending part equals the card's real balance.
- **Root cause.** By design; the friction is that pending rows that the bank already shows have to
  be confirmed one by one before the figures meet.

## F3 No bulk confirm up to a cutoff

- **Evidence.** The reconcile panel confirms candidates one at a time
  (`apps/web/src/ledger/reconcile-panel.tsx`, `patchBooking`). The ledger's selection bar
  (`booking-selection-bar.tsx`) can set a status for selected rows, but there is no "all up to the
  cutoff date" action and it is not offered in the reconcile flow.

## F4 Adjustment and "Zu verteilen"

- **Evidence.** `reconcileAccount` books the difference with a system payee and
  `categoryId ?? null`. In the form, "Zu verteilen" is offered only for income, or when editing a
  booking whose payee is a system adjustment (`allowReadyToAssign`, `capture-form.tsx`). A manually
  entered expense can never use it.
- **Root cause.** Policy in code. Needs the owner's decision at STOP 2: a dedicated adjustment type
  or "Zu verteilen" for expenses.

## F5 Imported rows without payee and category

- **Evidence.** `postBooked` in `apps/server/src/bank-sync/service.ts` imports with no `payeeId` and
  one split without category. Payee and category suggestions (`suggestedBankPayee`,
  `packages/db/src/repos/assignment-rules.ts`) are computed only for the review proposals and applied
  only on an explicit confirm. On the copy roughly half of the recent bank rows that are not
  transfers have no payee.
- **Bug inside.** The ledger row shows the memo when there is no payee
  (`booking-counterparty.ts`); the edit dialog shows the payee field only, so it is empty for the
  same booking.

## F6 Transfers between own accounts

- **Evidence.** `ownAccountSuggestion` matches own IBANs and account names in the bank text, but only
  as a proposal (`automatic: false`, exactly one hit). Nothing pairs two bank rows by amount and
  date across accounts; auto-linking works inside one account only. On the copy an incoming row
  from the owner's own IBAN and the funding debit of a wallet payment are plain uncategorised
  bookings, not transfers.

## F7 Pending rows and manual sync

- **Evidence.** Pending bank rows are fetched (`enable-banking.ts` accepts `PDNG`) but only become an
  inbox item; only booked rows become bookings. A manual sync exists (`POST /api/bank-sync/:id/sync`,
  button under Einstellungen › Datenquellen), limited to one per 15 minutes and four per day.
- **Root cause.** By design; the button is far from the account, and pending rows never reach the
  ledger.

## F8 Open invoice with partial refunds

- **Evidence.** No object ties an entered invoice to its later, smaller bank payment and its
  refunds. To be designed at STOP 3.

## F9 Contact repayment

- **Wording (reproduced in code).** The hint "Kategorie trägt … bis zur Rückzahlung"
  (`apps/web/src/ledger/split-editor.tsx`) is shown for every line with a contact share, also for an
  incoming repayment, where it says the opposite of what happens.
- **Balance (not reproduced).** On the copy the two bookings of the reported case carry no contact
  any more, so the wrong contact balance cannot be read from the data. Steps to try in a test
  ledger: expense paid 100 % for a contact, then an incoming partial repayment entered through the
  booking dialog; compare the contact's balance with outlay minus repayment.
- Settlement endpoints exist (`apps/server/src/api/contacts.ts`), reachable from the contact page
  only.

## F10 Payee validation

- **Evidence.** `contactEntryErrors` (`apps/web/src/ledger/booking-model.ts`) runs only in `save()`.
  "50/50 mit Kontakt" creates the share and leaves the payee empty, so the first save fails.

## F11 Category field appends

- **Reproduced** in the browser probe: with a prefilled category, a click into the field that
  already has the focus removes the selection; the next key is appended to the prefilled name.
  `combobox.tsx` selects the text only in the focus event (`selectAfterRender`), not when the value
  changes or on a click while focused.

## F12 Ctrl+A in the payee field

- **Not reproduced** (desktop Chromium, new booking). Ctrl+A selected the text and typing replaced
  it. No global key handler acts on "a" or on modified keys inside inputs. Open: the edit dialog,
  Safari and Firefox, and a held key during a re-render. No speculative fix.

## F13 Dropped characters in the note

- **Not reproduced** (desktop Chromium, fast and slow typing of digits and a comma). The note is a
  plain controlled textarea without key handler. Open: the edit dialog, the phone, typing while a
  save or refetch re-renders the form. No speculative fix.

## F14 Keyboard-first entry

- **Reproduced.** Tab order of a new booking: amount, status, payee, date, four calendar buttons,
  repeat, account, category, add line, note. The wanted order is date, payee, category, note,
  amount. Enter picks the highlighted category. "Speichern und neu" keeps the date; it keeps the
  account only when the dialog was opened from an account.

## D1–D3 Data gaps (dry run only, phase 6)

- D1: the missing fuel booking is in the copy (entered by the owner on the sync day).
- D2: the cash wallet is negative in the app and in the old tool, which cannot be true for cash;
  the difference needs a cash count from the owner.
- D3: the fuel card differs from the old tool by a few euros, the size of the discount lines the
  app books and the old tool does not.

## Proposed order

1. Phase 1: F1 (one balance function, depot cash shown apart, tests per account type).
2. Phase 2: F2–F4 after the owner's decision on the adjustment.
3. Phase 5 before phase 3: F11, F14, F10 are small and remove friction in every entry.
4. Phase 3: F5, F6, F7, F8.
5. Phase 4: F9.
6. Phase 6: data gaps as dry-run diffs.

## Outcome (20.12.2026)

The owner lifted the stops on 19.12.2026 ("implement all in order, full authority"). Decisions that
were open at the stops were taken by the lead and are listed here.

| Id  | Result                                                                                         |
| --- | ---------------------------------------------------------------------------------------------- |
| F1  | Fixed. Every account shows its own balance in sidebar and overview; depot cash stays with the depot ("Cash" line, part of the group sum) and is no longer added to the settlement account. |
| F2  | Fixed. The comparison shows the balance including pending bookings and what remains after confirming them. |
| F3  | Fixed. "Alle n vorgemerkten bis <Stichtag> bestätigen" confirms every pending booking up to the day in one step; the rest is one adjustment. |
| F4  | Decision, no code: the adjustment keeps its system payee and is booked against "Zu verteilen" for either sign (already so). An ordinary expense still needs a category, otherwise spending would leave the plan unnoticed. |
| F5  | Fixed for known counterparties. A new bank booking arrives with the payee its bank text is known for and, when exactly one stored or learned rule fits, with that category. It stays unchecked. Unknown bank texts still arrive empty and are learned on the first confirmation. |
| F6  | Unchanged by decision. The own-account transfer stays a one-click proposal under Prüfen; it is not created at import, because a wrong automatic pairing changes two account balances. |
| F7  | Partly. "Bank jetzt abrufen" is on the account page (same limits as before). Pending bank rows still do not become bookings: their identity and amount can change until they are booked. |
| F8  | Not built. Needs a design of its own (new object, migration). |
| F9  | Wording fixed: a contact share on an income names the debt instead of a repayment. The balance case could not be reproduced. Repayments are now settled inside the contact report (#1463). |
| F10 | Fixed. Missing payee and note of a contact booking are shown as soon as the share exists. |
| F11 | Fixed. Typing into a field that shows the chosen category starts a new search. |
| F12 | Not reproduced, no change. |
| F13 | Not reproduced, no change. |
| F14 | Partly. "Speichern und neu" keeps date and account. The tab order was not changed: the amount-first layout is the dialog's design, and the calendar stays reachable by keyboard. |
| D1  | Nothing to do. |
| D2  | Needs the owner's cash count. |
| D3  | No correction: the app is right, the old tool lacks the discount lines. |

## Part 2 (20.12.2026, #1467)

The owner asked to finish the remaining findings without further stops.

| Id  | Result |
| --- | ------ |
| F6  | Built, narrowly. A new bank booking whose text carries the complete IBAN of exactly one other own account arrives as a transfer (`linkImportedOwnTransfer`). Neutral transfers only, and not while the other account holds an unlinked opposite booking on another day. A partly known IBAN or an account name stays a proposal. The other account's later bank line ties to the created leg through the existing matcher. |
| F7  | Not built, with evidence. On the owner's copy the provider delivered one pending row among more than five hundred bank lines in six months: there is nothing to import. A manually entered pending booking is already tied to the later bank line (same amount, four days). |
| F8  | Built without a new object and without a migration. The invoice is the owner's pending booking; refunds are lines of it. An unchecked bank booking that is smaller offers "Rechnung begleichen": the difference becomes a refund line, the invoice takes amount, date and bank reference, the bank copy is removed (`invoiceTargets`, `mergeBankBooking`). Never preselected, never in a bulk step, one undo. |
| F14 | Built for the desktop. Tab follows Betrag → Empfänger → Datum → Kategorie → Notiz; the controls in between stay reachable with Shift+Tab. The visual layout is unchanged. |
| F12, F13 | Still not reproduced; no speculative change. |
