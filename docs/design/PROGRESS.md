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
| 3 Primitives (PageHeader, StatHero, SectionCard, ...) | done, released by the owner; PR #1430 | `packages/ui/src/components/blueprint.tsx`, `/dev/bauteile` section 9 |
| 4 Migration screen by screen + lint rule | in progress: Heute, Shell, Plan, Konten, Vermögen and Reports (first pass) done; Konten, Vermögen, Reports, lint rule open | see below |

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
VITE_BUDGET_REDESIGN=1 VITE_BUDGET_ASTRA=1 npm run build:e2e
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

## Phase 4: migration

Branches are stacked on `design/blueprint-audit` (#1430), one per screen, because the screens
share `packages/ui` and the shell.

| Screen | Branch | Status |
| --- | --- | --- |
| Heute | `design/blueprint-heute` | cards 1–5 are `SectionCard` (compact), links are `ActionLink`, coverage hint is a `StatusChip`; 203 literals replaced by tokens with `scripts/design/tokenize.mjs`; before/after in `screens/heute/` |
| Shell | `design/blueprint-shell` | sidebar: card, loan and cash balances in ink, red only on the pill; "+ Buchung" outlined on every page; before/after in `screens/shell/` |
| `Button` default not primary; heading, `small`, `th` reset (F3, F7) | `design/blueprint-buttons`, `design/blueprint-headings` | done |
| Plan | `design/blueprint-plan` | Prognose: sections 1–3 are `SectionCard`, red only on the first month below zero (D2), table heads as technical labels; 508 literals tokenised in `budget/`, `expected/` and the forecast stylesheets; before/after in `screens/plan/`. Open on Plan: expanders (F11), `Button` variants |
| Konten | `design/blueprint-konten` | overview uses the full width (D8, F8); 464 literals tokenised in `ledger/` and `contacts/`; before/after in `screens/konten/`. Open on Konten: review state as `StatusChip`, `Button` variants |
| Vermögen | `design/blueprint-vermoegen` | overview sections 1–3 are `SectionCard`, links `ActionLink`, task text wraps on the phone (F12); 319 literals tokenised in `wealth/`; before/after in `screens/vermoegen/`. Open: Portfolio pages (heads, several filled buttons) |
| Reports | `design/blueprint-reports` | catalogue and spending analysis use the circled position number (F5); 1,073 literals tokenised in `reports/` and `pages/`; before/after in `screens/reports/`. Open: period controls (F4), table heads (F10), expanders (F11) |
| Pass 2 | `design/blueprint-pass2` | Allokation, Sparpläne and Instrument use `SectionCard`; every visible report section carries a `SectionNumber`, counted by CSS because the sections differ per view. Sections inside a disclosure, the Explorer and the print sheets have none |
| Heroes and heads | `design/blueprint-heroes` | `StatHero` on Vermögen, Schulden, Sparpläne, Konten and every report (left, label above the figure, F10); Plan › Monat has the same label, surface and phone size; `SectionNumber` on Schulden and Plan › Jahr; before/after in `screens/heroes/`. Open: period controls (F4), table heads (F10), expanders (F11), `Button` variants (F3), heading reset (F7) |
| Report heads and tables | `design/blueprint-report-controls` | every report table head in the label style (14 head styles measured, one left; print sheets keep their paper type, F10); period segments without the narrow padding, steps as wide as the month stepper, no empty slot before the data basis, project filter at body size (F4); before/after in `screens/report-controls/`. Open: Vermögensreport › Gesamt still picks its range with a select, expanders (F11), `Button` variants (F3), heading reset (F7) |
| Expanders | `design/blueprint-disclosures` | one expander row on every page (38 summary forms measured on 109 routes, one left; menus, view switches and collapsible card titles excluded, F11/D5); before/after in `screens/disclosures/`. Whether single expanders go stays the owner's call per page. Open: `Button` variants (F3), heading reset (F7), Vermögensreport › Gesamt range select |
| Buttons | `design/blueprint-buttons` | `Button` defaults to `secondary` (outlined); 200 uses without a variant now name one (152 primary, 29 secondary, 8 danger); "+ Investment" on Vermögen outlined like "+ Buchung" (D1); toggle groups and source sync buttons no longer filled. Measured on 112 routes: no route with two filled page actions left except the component gallery; before/after in `screens/buttons/`. Inbox buttons without a variant are now outlined (inbox files not touched). Open: heading reset (F7), Vermögensreport › Gesamt range select |
| Headings and weights | `design/blueprint-headings` | type reset in `base.css` for `h1`–`h6`, `small`, `strong`, `b`, `th` (zero specificity, Blueprint build only); literal weights 620, 650, 700 → `--fw-strong` outside the inbox (F7, D10). Measured on 110 routes: 5,252 of 11,019 such elements were off the scale, 28 after (inbox and a few elements with page-specific weights); before/after in `screens/headings/`. Open: Vermögensreport › Gesamt range select |
| Contact statement card | `design/blueprint-contact-card` | the contact statement (Konten › Kontakte › person) sat directly on the grid; it is now one white card with the section-card border, radius and padding, and "Stand am" uses the input primitive. Before/after in `screens/contact-card/`. |
| Vermögensreport range | `design/blueprint-networth-range` | Vermögensreport › Gesamtübersicht picks its range with the one report period control (presets, steps, range popover) like Vermögen und Schulden and Vermögensverlauf, no longer a select with hand-built arrows (F4). Stepping from a preset now follows the shared rule (YTD steps to the previous calendar year). Before/after in `screens/networth-range/`. Open: none of F3, F4, F7, F10, F11 |
| Lint rule against new literals | `design/blueprint-lint` | done, see "Literal ratchet" |

Per screen: migrate the card heads and links to the primitives, run
`node scripts/design/tokenize.mjs <css files>`, update the tests that address the old head, run
every e2e spec that greps for the touched classes or texts, capture before/after.

Left on Heute on purpose: the lead card ("Frei bis Gehalt") and the wealth card are heroes with
their own layout and become `StatHero` together with the shell PR; amounts still use the local
`eur()` helper; off-scale spacing values (for example 28 px, 14 px) wait for a manual pass.

Open question for the owner: on the phone the cards appear in the order 3-1-2-4-5 ("Als
Nächstes" first). BLUEPRINT §4.1 asks for the same order as on the desktop. Not changed yet,
because it moves the tasks below two charts.

## Literal ratchet

`node scripts/design/check-literals.mjs` runs in `npm run lint`. It counts hard-coded colour, font-size, font-weight, spacing, radius and shadow values per stylesheet and fails when a file holds more than its entry in `scripts/design/literal-baseline.json` (965 values in 83 files at introduction; a new stylesheet starts at zero). After a clean-up, lower the baseline with `--update`; never raise it.
