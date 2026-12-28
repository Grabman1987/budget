# Depot cash check – progress

Brief: the owner's local prompt `depot-check-claude-code-prompt.md`. The repository is public: no
amounts, holdings or account ids here. The bridge with amounts is in the owner's local folder
`C:\FinanzApp_local\codex-queue\depot-check\bridge.md`.

**Status: Phase 1 done, STOP 1. Next: the owner's OK, then Phase 2 (design only).**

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
