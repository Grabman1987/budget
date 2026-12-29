# Sync findings 2026-12-27 – progress

Findings F15–F31 from the owner's full account sync, continuing
[2026-12-19](2026-12-19-sync-findings.md). The brief is kept in the owner's local notes as
`budget-app-sync-prompt-2026-12-27.md`. The repository is public: no real amounts, account, payee or
person names here.

**All findings of the brief are live, the last ones (F5, F24–F27, F29–F31) with #1510.** Left are the owner's
own checks, see the end.

Evidence: a local read-only copy of the production database (2026-12-27), a static read of the code
and failing tests named `*.sync27.test.ts(x)` on the local branch `investigate/sync-2026-12-27`.

## F1–F14

| Finding                     | Status on main                                                              |
| --------------------------- | --------------------------------------------------------------------------- |
| F1, F2, F3                  | done and tested; the F2 headline continues in F22                           |
| F4                          | live (option A)                                                             |
| F5                          | live: card lines show the merchant, the raw text stays stored and in the details |
| F6, F8, F9, F10, F11, F14   | done and tested; the original F9 balance case was never reproduced          |
| F7                          | partly: sync button exists without its own test, pending rows by decision   |
| F12                         | not reproduced                                                              |
| F13                         | continues in F21                                                            |

## F15–F31

| ID  | Class              | Status         | Root cause and evidence                                                                                                                                   | Effort | Phase |
| --- | ------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----- |
| F15 | Data error         | fixed in data  | An operator run on 2026-11-27 raised the opening balance because it summed bookings before the opening date. The API lock for checked accounts was bypassed. | S      | 1     |
| F16 | Feature gap        | live | The warning in Prüfen and on the account page names the cause (opening balance, its day, bookings, unlogged rest). Migrations compare all balances before the commit and roll back on a deviation; the deploy then returns to the previous image. | M      | 1     |
| F17 | Bug / gap          | live           | The cash transfer of a trade is offered only for uploaded confirmations (`trade-panel.tsx`), not for manual entry.                                        | S–M    | 1     |
| F18 | Bug                | live | Table, chart and Heute used three engines. They now read one source of planned dates (`account-upcoming.ts`); debits come before credits within a day; Heute and the account page warn at the agreed credit limit. | M–L    | 2     |
| F19 | Bug + gap          | live | Planned payments are matched right after a write, by target account or by a counterparty the owner confirmed before; anything ambiguous stays a proposal. A card settlement can take the card balance or the last statement (migration 0065). | M      | 2     |
| F20 | Bug                | live | Fixed: odd amounts never throw; a negative amount offers the other kind in one click; a negative transfer, a zero booking and more than 1 billion euro are refused; a render error stays in the dialog. | S–M    | 3     |
| F21 | Unproven           | cause found, live | Lost characters not reproduced. The slow keys come from CSS, not React: each key in the note changed a DOM text node, which re-checked the page-wide `:root:has()` rules and restyled the whole page. | open   | 3     |
| F22 | UX friction        | live | The headline leaves out pending bookings; the placeholder shows the confirmed balance; transfers carry no counter account.                               | M      | 4     |
| F23 | Feature gap        | live | The month close has such a list, only inside a close.                                                                                                     | M      | 4     |
| F24 | Feature gap        | live | No quantity check and no trade kind for fees in kind.                                                                                                     | L      | 5     |
| F25 | Feature gap        | live | The valuation API takes one account at a time.                                                                                                            | S–M    | 5     |
| F26 | Display bug + gap  | live | The register label looks at the category only, not at the income type; no suggestion for distributions.                                                  | S–M    | 5     |
| F27 | Bug                | live | Built: searchable category list in the cell; only Enter or a click saves; plain shortcut keys stay silent in fields, lists and dialogs. | M      | 6     |
| F28 | Bug                | live | Fixed: the exact, else the first payee match is highlighted and Enter takes it without saving; Esc or Tab keeps a new name. | S      | 6     |
| F29 | UX friction        | live | Built: names get the room of the repeated limit and of the hidden pencil; a transfer shows the other account; full text by title and on focus. | M      | 6     |
| F30 | Feature gap        | live | Built: the details panel starts with every split part and the note, if there are any. | S      | 6     |
| F31 | UX friction        | live | Built: delete stands alone on the left in danger colour, discard and save on the right. | S      | 6     |

Additional findings: the overdraft field exists but is empty everywhere, and alerts compare with
zero; the matcher ignores the planned target account; a very large amount sent to the API can break
the account list.

## Log

- 2026-12-27: phase 0 complete. F15 corrected in production after the owner's approval, with backup,
  dry run and a comparison of all accounts at six dates; only the affected account changed. The
  safeguard against a repeat is F16.

- 2026-12-27: owner chose the order F20/F28 with F4 and F21 (STOP 3), then F18/F19 (STOP 2), then
  F16/F17. F21: no character is lost in Chromium either (typed, key burst, paste; normal and four
  times slower CPU; `e2e/sync27-typing.spec.ts`), but one key press costs about 50 ms, 265 ms on the
  slower CPU, because the whole dialog renders again. F4: the ledger already accepts an outflow with
  an income type; it lowers the money to assign and needs no classification
  (`passed-on-income-f4.sync27.test.ts`). Only the entry dialog does not offer it.

- 2026-12-27: F4 (option A), F20, F21 and F28 built. F21: a controlled React textarea mirrors its
  value into a child text node; that change made Chromium re-check every `:root:has()` rule and
  restyle about 5,000 elements per key. On a register with 150 bookings a key in the note went from
  about 50–100 ms to 15–18 ms, in the amount from 28 to 11 ms. Side effect of F4: an outflow with an
  income type but no category now lowers that income in the reports; before it counted as spending
  without a category.

- 2026-12-27: F18 and F19 built. A dry run on the local copy changed no balance; four open dates were
  linked, each with exactly one candidate, and a second run changed nothing. Off-budget cash accounts
  appear in the forecast once a credit limit is entered.

- 2026-12-28: F18 and F19 live (migration 0065) together with the clearer target allocation settings
  (#1502). Backup first; the release changed no balance and no count on 21 accounts at five dates. Credit
  limits, target accounts and the card amount source entered after a dry run, balances again unchanged.

- 2026-12-28: the capture dialog fell apart after a visit to Kontakte: that page loaded `ledger.css` a
  second time, outside the cascade layers, so its old rules beat the dialog's own. The same second copy
  of `expected.css` sat behind the payment details. Both removed; `style-imports.test.ts` refuses a new
  one. Payment names keep their room beside the open details.

- 2026-12-28: F16 and F17 examined read-only. F16: the inbox already warns when the latest check no longer
  matches, but it does not name an opening-balance change, and migrations compare no balances. F17: the
  counter booking exists on the server and is offered only for broker confirmations; all existing depots
  are settled to zero, so no existing trade needs a change.

- 2026-12-28: owner decided (STOP 1): F17 books trade and transfer in one step, F16 gets both the named
  cause and the balance comparison at migrations. F17 built: a new trade of a depot with a settlement
  account preselects it, unless the depot already holds the money; editing the trade moves its transfer
  along, undo takes both back. Existing trades are untouched, no migration.

- 2026-12-28: F16 built. Cause: the change log is walked backwards, so an opening-date change is measured
  with the bookings of its own moment and all effects add up to the cent; a rest is called an unlogged
  change. Guard: fingerprint per account and month before pending migrations, comparison before the commit,
  about 0.5 s for 200,000 synthetic bookings, nothing on a normal start. Five operator commands run under
  the same comparison. No migration in this change.

- 2026-12-28: owner approved the sketch for F22 and F23 (STOP 4). F22 built on `feat/reconcile-flow`, not
  live: empty bank field, one difference that includes the selected pending bookings, one explanation, one
  step to confirm and lock, a separate decision to book a difference off. The server confirms through the
  single status change instead of a raw write and answers 409 when a selected booking changed. No migration.

- 2026-12-28: F23 built on the same branch, not live: `/konten/abgleichen` with one row per open account,
  one common write for all accounts without a difference, an older bank balance shown but never counted.

- 2026-12-28: F24 built on `feat/investment-checks`, not live. A difference of the depot check gets a reason;
  a fee, a reward or something else is booked as a delivery over the difference with amount 0, together with the
  check in one undo. A missing trade opens the trade form. Tests on the existing figures: no external flow, a fee
  lowers and a reward raises the return, cost leaves in proportion, a reward costs 0, no cash moves. Known effect,
  left as it is: any delivery of a depot sets `basisKnown` to false in the project index (`project-index.ts`), so a
  project tagged on transfers to that depot no longer gets a result there. No migration.
- 2026-12-28: F25 built on `feat/investment-checks`, not live. "Werte aktualisieren" is one table for all open
  manually valued accounts; the write of the single value is shared, so date, lock and product rules are the same.
  All or none, one undo, 409 when an old value or its day changed meanwhile. No migration.
- 2026-12-28: F26 built on `feat/investment-checks`, not live. A booking outside the budget shows its income type,
  "Investment" or "Außerhalb des Budgets" instead of a missing category; the filter "ohne Kategorie" lists budget
  accounts only. Prüfen, Heute and the counts already left those accounts out, now covered by a test. A regular
  distribution that is overdue is a computed hint in Prüfen; it books nothing and never holds a month open.
  No migration.
- 2026-12-28: F27, F29, F30, F31 and F5 built on `feat/everyday-usability`, not live, no migration.
  Ctrl+K, Ctrl+Shift+H and Alt+Shift+arrow keep working in fields and dialogs (hiding amounts must stay
  reachable); only keys that typing can trigger are blocked. `readableBankPayee` is display only: stored
  payees, alias keys, rules and search are unchanged.

- 2026-12-29: owner gave full authority to finish F24–F31 without further stops. Both branches merged into
  `feat/investment-checks` (#1510) and released together. No migration.

## Next action

Nothing left to build. With the owner: first quantity check of the depots, a new check of the accounts with an
outdated one, and the acceptance of the stories marked "live (Nutzerabnahme offen)".

Seen on the way, not changed: a delivery makes the cost basis of a project tagged on transfers to that depot
unknown; the cost report shows fees in money only, not fees in kind.
