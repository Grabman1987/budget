# Design consistency: progress

Goal: make the Budget app consistent in its own Blueprint style (technical drawing, not a generic
fintech dashboard). Reference: Figma "FinanceApp – Blueprint Design V2". Every phase ends with a
STOP: the owner sees the result and releases the next phase.

Branch `design/blueprint-audit`. The 220 route screenshots (`before/`), the per-value inventory
tables (`inventory/*.tsv`) and `inventory/dom-audit.json` are local artefacts and not in the
repository; the commands below rebuild them.

## Phases

| Phase                                                 | Status                         | Result                                                                    |
| ----------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------- |
| 1 Audit (no code changes) | done, released by the owner | [`AUDIT.md`](AUDIT.md), [`before/`](before/), [`inventory/`](inventory/) |
| 2 Spec (`blueprint-design` skill, `BLUEPRINT.md`) | done, released by the owner (D1–D11 as proposed) | [`SKILL.md`](../../.claude/skills/blueprint-design/SKILL.md), [`BLUEPRINT.md`](BLUEPRINT.md), [`AUDIT.md` §9](AUDIT.md), `AGENTS.md` |
| 3 Primitives (PageHeader, StatHero, SectionCard, ...) | done, waiting for the owner | `packages/ui/src/components/blueprint.tsx`, `/dev/bauteile` section 9 |
| 4 Migration screen by screen + lint rule              | not started                    |                                                                           |

## Phase 1: what exists

- `scripts/design/inventory.mjs`: lists every hard-coded colour, font size, spacing, radius, shadow
  and font weight outside the token files. Output: `docs/design/inventory/*.tsv` (value, file,
  line, property, nearest token) and `summary.json` (clusters).
- `scripts/design/screenshots.ts`: seeds the synthetic ledger (`scripts/db-seed.ts`), starts a
  local server and captures every route shape at 1440 px and 390 px into `docs/design/before/`
  (`routes.json` maps files to routes). Never run it against a real ledger.
- `scripts/design/audit-dom.ts`: measures the rendered pages (primary buttons, colour of negative
  amounts, position numbers, link arrows, pills, target sizes, overflow at 390/320 px, axe WCAG 2.2
  A/AA). Output: `docs/design/inventory/dom-audit.json`.
- `docs/design/AUDIT.md`: the findings, ranked, with file and line.

Rebuild everything:

```sh
VITE_BUDGET_REDESIGN=1 npm run build:e2e
node scripts/design/inventory.mjs
npx tsx scripts/design/screenshots.ts docs/design/before 4520
npx tsx scripts/design/audit-dom.ts docs/design/inventory/dom-audit.json 4530
```

## Open before Phase 2

- The owner's draft `blueprint-design/SKILL.md` (pasted in the originating session) is not in this
  worktree yet. Phase 2 starts from it.
- Link to the Figma file "FinanceApp – Blueprint Design V2" (file key) for the token comparison.
- Decisions listed at the end of `AUDIT.md`.

## Not touched in Phase 1

`apps/web/src/inbox/` (Prüfen, branch `ui/inline-field-radius` of the originating session) and the
server. Both are inventoried and screenshotted, not changed.

## Phase 2: what exists

- `.claude/skills/blueprint-design/SKILL.md`: the owner's draft with the token contract mapped to
  the existing tokens and their values.
- `docs/design/BLUEPRINT.md`: the long form with reasons, do/don't examples and 14 crops in
  `docs/design/blueprint/` (cut from `before/`, sample ledger).
- `docs/design/AUDIT.md` §9: every deviation from the draft (V1–V12) with its reason.
- `AGENTS.md`: points to the skill and to BLUEPRINT.

Nothing is committed. No token, CSS or component has changed.

Open before Phase 3: decisions D1–D11 in BLUEPRINT §9; the figma.com link for the comparison with
"FinanceApp – Blueprint Design V2"; whether `DESIGN.md` is updated in the Phase 3 PR (new tokens:
weights, four spacing steps, `--tracking-label`).

## Phase 3: what exists

- Tokens: block `blueprint:` in the `DESIGN.md` front matter, generated into
  `packages/ui/src/styles/blueprint-tokens.css` (`--space-2/-6/-10/-20`, `--fw-regular/-medium/
  -semibold/-strong`, `--tracking-label`). A separate file because
  `redesign-tokens.test.ts` pins `tokens.css` and `scale-tokens.css` byte for byte.
- Primitives in `packages/ui/src/components/blueprint.tsx`: `Amount`, `StatusChip`,
  `ActionLink`, `SectionCard`, `StatHero`, `PageHeader` (+ `PeriodStepper`),
  `ChartAnnotation`. Styles in `packages/ui/src/styles/blueprint.css`, tokens only, new class
  names (`bp-*`), not gated by the redesign marker because nothing existing uses them.
- Gallery: `/dev/bauteile`, section 9 (`apps/web/src/routes/bauteile-blueprint.tsx`).
- Tests: `packages/ui/src/components/blueprint.test.tsx`, one more case in
  `redesign-tokens.test.ts`.
- `scripts/design/screenshots.ts` takes a third argument with routes to capture only those.

Deliberately not done in Phase 3 (they change existing screens, so they belong to Phase 4):
`Button` still defaults to `primary`; "+ Buchung" is unchanged; no heading reset in `base.css`;
no screen uses the primitives; the lint rule against new literals.

Worktree note: `node_modules` is a folder of junctions into the main checkout, with `@budget/*`
pointing at this worktree. Never commit it.
