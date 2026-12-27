# Sync findings 2026-12-27 – progress

Findings F15–F31 from the owner's full account sync, continuing
[2026-12-19](2026-12-19-sync-findings.md). The brief is kept in the owner's local notes as
`budget-app-sync-prompt-2026-12-27.md`. The repository is public: no real amounts, account, payee or
person names here.

Work stops at each STOP until the owner decides. **Now: F4, F20, F21 and F28 (`fix/sync27-entry`)
and F18 and F19 (`feat/sync27-forecast`) are built and wait for the owner's approval to merge.**

Evidence: a local read-only copy of the production database (2026-12-27), a static read of the code
and failing tests named `*.sync27.test.ts(x)` on the local branch `investigate/sync-2026-12-27`.

## F1–F14

| Finding                     | Status on main                                                              |
| --------------------------- | --------------------------------------------------------------------------- |
| F1, F2, F3                  | done and tested; the F2 headline continues in F22                           |
| F4                          | built (option A), waiting for the owner's approval to merge                 |
| F5                          | partly: known payees are filled in; card lines stay raw because of F19      |
| F6, F8, F9, F10, F11, F14   | done and tested; the original F9 balance case was never reproduced          |
| F7                          | partly: sync button exists without its own test, pending rows by decision   |
| F12                         | not reproduced                                                              |
| F13                         | continues in F21                                                            |

## F15–F31

| ID  | Class              | Status         | Root cause and evidence                                                                                                                                   | Effort | Phase |
| --- | ------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----- |
| F15 | Data error         | fixed in data  | An operator run on 2026-11-27 raised the opening balance because it summed bookings before the opening date. The API lock for checked accounts was bypassed. | S      | 1     |
| F16 | Feature gap        | mostly exists  | Checkpoints and a review warning exist; only the latest check counts, an opening-balance change is not named, migrations do not compare balances.          | M      | 1     |
| F17 | Bug / gap          | confirmed      | The cash transfer of a trade is offered only for uploaded confirmations (`trade-panel.tsx`), not for manual entry.                                        | S–M    | 1     |
| F18 | Bug                | built | Table, chart and Heute used three engines. They now read one source of planned dates (`account-upcoming.ts`); debits come before credits within a day; Heute and the account page warn at the agreed credit limit. | M–L    | 2     |
| F19 | Bug + gap          | built | Planned payments are matched right after a write, by target account or by a counterparty the owner confirmed before; anything ambiguous stays a proposal. A card settlement can take the card balance or the last statement (migration 0065). | M      | 2     |
| F20 | Bug                | built | Fixed: odd amounts never throw; a negative amount offers the other kind in one click; a negative transfer, a zero booking and more than 1 billion euro are refused; a render error stays in the dialog. | S–M    | 3     |
| F21 | Unproven           | cause found, built | Lost characters not reproduced. The slow keys come from CSS, not React: each key in the note changed a DOM text node, which re-checked the page-wide `:root:has()` rules and restyled the whole page. | open   | 3     |
| F22 | UX friction        | confirmed      | The headline leaves out pending bookings; the placeholder shows the confirmed balance; transfers carry no counter account.                               | M      | 4     |
| F23 | Feature gap        | partly exists  | The month close has such a list, only inside a close.                                                                                                     | M      | 4     |
| F24 | Feature gap        | confirmed      | No quantity check and no trade kind for fees in kind.                                                                                                     | L      | 5     |
| F25 | Feature gap        | confirmed      | The valuation API takes one account at a time.                                                                                                            | S–M    | 5     |
| F26 | Display bug + gap  | confirmed      | The register label looks at the category only, not at the income type; no suggestion for distributions.                                                  | S–M    | 5     |
| F27 | Bug                | proven by test | The inline category is a native select that saves on first change and drops the focus, so a shortcut opens capture.                                       | M      | 6     |
| F28 | Bug                | built | Fixed: the exact, else the first payee match is highlighted and Enter takes it without saving; Esc or Tab keeps a new name. | S      | 6     |
| F29 | UX friction        | read from CSS  | Fixed columns and the detail panel leave no room for the name; the transfer text has no title. Not measured yet.                                         | M      | 6     |
| F30 | Feature gap        | confirmed      | The details panel shows neither splits nor note.                                                                                                          | S      | 6     |
| F31 | UX friction        | confirmed      | Delete sits beside discard; undo exists, a confirmation only for protected or multi-row deletes.                                                         | S      | 6     |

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

## Next action

Owner's approval to merge `fix/sync27-entry`, then `feat/sync27-forecast` (backup before release:
migration 0065). After that the limits, target accounts and card amount sources with a dry run.
