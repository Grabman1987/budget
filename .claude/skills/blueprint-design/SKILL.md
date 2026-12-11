---
name: blueprint-design
description: Visual design rules for the Budget app (Grabman1987/budget). Use for ANY UI change in this repo — new screens, components, charts, styling, refactors that touch markup or CSS. Enforces the Blueprint engineering-drawing style and the shared tokens/primitives; overrides generic UI or fintech defaults.
---

# Blueprint Design System — Budget App

The app looks like a **technical drawing**, not a fintech dashboard: drafting grid, ink lines,
position numbers, dimension lines, precise tabular numbers. Every UI change must strengthen this
language, never dilute it.

Source of truth, in order: `SPEC.md` → `DESIGN.md` (tokens are generated from its front matter) →
`docs/design/BLUEPRINT.md` (rules with examples) → this skill (short form) → Figma "FinanceApp –
Blueprint Design V2". If they conflict, stop and ask. Where this skill deviates from the owner's
first draft, the reason is in `docs/design/AUDIT.md` §9 (marked `V1`…`V12` below).

## 0. Non-negotiables

- Never replace the Blueprint style with generic fintech/SaaS look: no gradient hero cards, no
  glassmorphism, no pastel icon bubbles, no oversized rounded corners, no drop-shadow stacks, no
  emoji as UI decoration, no decorative illustrations. (Category icons are the one existing use of
  emoji: monochrome Noto Emoji, data, not decoration.)
- Never hardcode colors, font sizes, font weights, spacing, radii or shadows. Use tokens
  (`var(--…)`). If a token is missing, add it to the `DESIGN.md` front matter, run
  `npm run tokens -w @budget/ui` and document it in `BLUEPRINT.md` — don't inline a literal and
  don't edit the generated files by hand.
- `color-mix()` and raw `rgba()` only inside token definitions, never in component CSS.
- Never build an ad-hoc version of something a primitive covers (§4). Extend the primitive.
- No logic changes inside design PRs.

## 1. Tokens

Generated from `DESIGN.md` into `packages/ui/src/styles/{tokens,scale-tokens,redesign-tokens,blueprint-tokens}.css`;
local scales in `packages/ui/src/styles/scales.css`. The existing names are the contract (`V1`).
Light values below; dark values are in the same files.

**Color — semantic, not decorative**

| Role (draft name)                       | Token                                           | Light value                           | Use                                                        |
| --------------------------------------- | ----------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| paper (`--paper`)                       | `--ground`                                      | `#f2f5f9`                             | page background under the grid                             |
| grid (`--grid-minor/-major`)            | `--grid-ink`, `--drafting-grid-size`            | ink at 14 %, `40px 8px`               | drafting grid lines                                        |
| surface                                 | `--surface` · `--surface-2`                     | `#ffffff` · `#f6f8fb`                 | cards/sheets · quiet inner areas, table heads              |
| ink                                     | `--ink`                                         | `#0b1b33`                             | primary text, key numbers, **all balances**                |
| ink muted (`--ink-muted`)               | `--ink-2` · `--ink-3`                           | `#3a4e6e` · `#4d6a89`                 | secondary text · labels, axes (5.6:1 on white)             |
| line                                    | `--rule` · `--rule-strong` · `--card-border`    | `#d3deec` · `#6786ac` · ink at 8 %    | dividers, table rules · field borders · card edge          |
| accent (`--accent`)                     | `--primary` (= `--line`) · `--primary-hover`    | `#1747a6` · `#0f3a8f`                 | links, focus, selection, chart main line, primary button   |
| selection tint                          | `--tint` · `--tint-2`                           | primary at 6 % · 11 %                 | hover, selected row, focus halo                            |
| state ok (`--state-ok`, `-bg`)          | `--on-good-soft` on `--good-soft`               | `#1b5632` on `#dcefe1`                | checked / covered                                          |
| state open (`--state-open`)             | `--ink-2` on `--quiet-soft`                     | `#3a4e6e` on `#eef1f5`                | pending / to review — neutral, not a signal (`V3`)         |
| state due (`--state-due`)               | `--warning` on `--warning-soft`                 | `#8a5300` on `#fff3d6`                | due / overdue — amber (`V3`)                               |
| state critical (`--state-critical`)     | `--red` on `--red-soft`                         | `#c42a1f` on red at 8 %               | the user must act                                          |
| signed deviation                        | `--plus-ink` · `--minus-ink`                    | `#0b7285` · `#b8380a`                 | direction of a deviation only, never a state (`V10`)       |
| budget classes                          | `--need` · `--want` · `--future`                | `#1747a6` · `#3d86e0` · `#0c7a86`     | 50/30/20 classes, with `--hatch-*` as second cue           |

No further signal colour (DESIGN.md, Signal Rule). Red, amber and green never decorate.

**Typography**

- Two families (`V4`): `--font-ui` Archivo for everything, `--font-tech` Barlow Semi Condensed for
  uppercase technical labels and chart lettering only. All numbers:
  `font-variant-numeric: tabular-nums`.
- Type scale tokens only (`V5`), desktop / phone px:

  | Draft role | Token                                    | Size             |
  | ---------- | ---------------------------------------- | ---------------- |
  | hero       | `--fs-dimension`                         | 56 / 40          |
  | —          | `--fs-display`                           | 28 / 24          |
  | —          | `--fs-figure` (stat in a card)           | 24 / 22          |
  | h2         | `--fs-headline` (page title)             | 20 / 18          |
  | h3         | `--fs-title` (card title)                | 16 / 17          |
  | body       | `--fs-body` · `--fs-table`               | 15 / 16 · 14 / 15 |
  | small      | `--fs-meta` · `--fs-measure`             | 13 · 14          |
  | micro      | `--fs-label` · `--fs-chart-label`        | 12               |
  | —          | `--fs-revision` (phone tab bar only)     | 11               |

  Each has a matching `--lh-*`. No other sizes; every heading element gets a size from this table
  (browser default heading sizes are a bug).

- Weights: `--fw-regular 400`, `--fw-medium 500`, `--fw-semibold 600`,
  `--fw-strong 640`. Nothing else; `<b>`/`<strong>` map to `--fw-semibold`.
- Label above a value: one style everywhere — `--font-tech`, `--fs-label`, uppercase,
  `letter-spacing: var(--tracking-label)` (0.06em), `--ink-3`. Never as a kicker above a heading
  (DESIGN.md, Lettering Rule). No mixing of uppercase and sentence-case labels for the same role.

**Space, shape, motion**

- Spacing (`V6`): `--space-xs 4`, `-sm 8`, `-md 12`, `-lg 16`, `-xl 24`, `-gutter 32`,
  `-section 44` px; plus `--space-2`, `--space-6`, `--space-10`, `--space-20` (px in
  the name). Padding, gaps and margins only from this scale.
- Radius (`V7`): `--radius-xs 4` (marks, checkboxes), `--radius-sm 8` (controls, inputs),
  `--radius-sheet 12` (cards, dialogs), `--radius-stamp 3` / `--radius-titleblock 2` (stamps, title
  block), `--radius-pill` (status chips only), `--radius-round` (position numbers, dots). Nothing
  rounder than 12 px on a rectangle.
- Strokes: `--stroke-hairline 1`, `--stroke-measure 1.5`, `--stroke-active 2`, `--stroke-focus 2`.
- Borders over shadows. `--card-shadow` (1 px hairline shadow) on cards, `--shadow` for floating
  layers (menus, dialogs, popovers) and nothing else. No inset shadows as borders: use `border`.
- Controls: `--control-height` (44 touch, 36 fine pointer), `--field-height` (44 / 38), `--touch 44`.
- Motion (`V9`): state changes `--t-fast` (160 ms) with `--ease-out`; `--t-panel` (260 ms) only for
  panels entering, `--t-plot` (900 ms) only for the first draw of a chart. All of it off under
  `prefers-reduced-motion`.

## 2. Amount & color rule (the most important rule)

- Negative balances are **not** red by default. Show them in `--ink` with a proper minus sign
  (U+2212 `−`), German formatting `−6.753,75 €`. This includes credit-card and loan balances in the
  sidebar (owner decision 05.10.2026).
- Red (`--red`) only when the user **must act**: over budget, coverage missing, account dipping
  below zero before the next secured income, over-allocated funds. In a projection only the hero
  value and the first period that turns negative are red; later periods stay in ink.
- Deviations (Ist − Plan, change to target) may use `--plus-ink` / `--minus-ink` with an explicit
  sign, only in deviation contexts ("+1,5 Pp zum Ziel"), not for every positive number (`V10`).
- Sidebar balances: neutral text, no colored pills — except critical state.
- Always render amounts through the `Amount` primitive (formatting, sign, color, tabular nums).

## 3. Blueprint vocabulary

- **Position numbers**: every content section on Heute, Plan, Konten, Vermögen and report pages is
  a `SectionCard` with a circled position number ①②③ in reading order, per page, like a drawing's
  item list. Numbers restart per page and keep the same order at 390 px. One form only (24 px
  circle, `--stroke-hairline`, number in `--fs-label`); no `01 ·` prefixes, no plain numerals.
  Einstellungen and dialogs carry none.
- **Dimension lines** in charts: reference values (cap, plan, target, low point) are drawn as thin
  `--line-2` reference lines (`--stroke-hairline`) with end ticks and a direct label in the label
  style (e.g. `DECKEL 2.380 €`, `TIEFSTAND −13.814,84 €`). Prefer direct labels over legends.
- **Title block**: each page header behaves like a drawing title block: page title left,
  period/view control in a fixed slot, global actions right.
- **Hatching** (`--hatch-want`, `--hatch-future`, `--hatch-bound`) for class distinction and for
  projected/"not yet" ranges — used consistently in bars and charts, never for decoration.
- Lines over fills: actual = solid 1.5 px `--line`; plan/forecast = dashed `7 5`; previous period =
  dash-dot `12 4 2 4`; today = dotted vertical. Fills only as a light area under the main series,
  if at all.

## 4. Primitives (use, don't recreate)

In `packages/ui/src/components/blueprint.tsx` (styles: `packages/ui/src/styles/blueprint.css`),
shown with every state on `/dev/bauteile`, section 9. `PeriodStepper` is the period switcher for
the `PageHeader` slot.

| Primitive         | Contract                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PageHeader`      | title · optional period switcher (`‹ Dezember 2026 ›`) · optional view dropdown · actions slot. Same position on every page.                                         |
| `StatHero`        | label (label style) · hero amount via `Amount` · optional sub-line · optional warning row. Left-aligned.                                                             |
| `SectionCard`     | position number · title · optional `ActionLink` top-right · body. Head never wraps into the title. No card inside a card.                                            |
| `Amount`          | value in cents, currency, `tone: auto \| neutral \| critical \| ok \| delta`, size. `auto` = ink; `delta` = plus/minus ink with sign.                                |
| `StatusChip`      | exactly 4 states: `ok` (✓ geprüft), `open` (offen), `due` (fällig), `critical` + optional relative time ("vor 21 Tagen"). Icon and text, never colour alone.         |
| `ActionLink`      | navigation only, always with trailing `→` ("Alle →", "Details →"). Never triggers an action.                                                                         |
| `Button`          | `primary` (max ONE per page, never the default variant), `secondary`, `ghost`.                                                                                       |
| `ChartAnnotation` | reference line, dimension line, callout with label.                                                                                                                  |

## 5. Layout

- Full width (`V8`, owner decision 05.10.2026): pages use the whole content area
  (`--page-max: none`) on a 12-column grid with `--space-xl` gutters; only text, forms, dialogs and
  print are narrower. Content may use a right **inspector column** (pattern from Plan). Tables and
  cards fill their columns — no half-width tables floating on empty grid, no page-specific
  `max-width`.
- Global action "+ Buchung" sits in the topbar on every page with identical styling (outlined,
  `secondary`; it does not count as the page primary). Page-specific primary actions (e.g.
  "+ Investment") go in the `PageHeader` actions slot; at most one filled button per page.
- Desktop first (1440px), must work at 390px and reflow at 320px: inspector collapses below
  content, tables become stacked rows, hero numbers scale via `--fs-dimension`.
- Dense, one-line table rows. No explanatory meta text, no counts for their own sake.

## 6. Copy & formatting

- German UI, de-AT formatting: `1.234,56 €`, dates `07.12.`, `Dezember 2026`. Code and docs English.
- Short, technical labels. No exclamation marks, no marketing tone.
- Empty states state the fact and the next action ("Keine Ziele für diesen Monat. Ziel anlegen →").

## 7. Accessibility floor

- Text contrast ≥ WCAG AA (4.5:1; 3:1 for ≥ 18.66px bold). Applies to micro labels and axes.
- State is never conveyed by color alone: icon or text in every `StatusChip` and critical amount.
- Visible focus ring on all interactive elements: `outline: var(--stroke-focus) solid var(--line)`,
  offset 2 px. Hit targets ≥ 32px desktop, 44px touch (`--touch`), never below 24 px.
- Respect `prefers-reduced-motion`; motion only for state changes (see §1).

## 8. Definition of done for any UI change

1. Only tokens and primitives used; `node packages/ui/scripts/check-css-scale.mjs` and the token
   lint pass (no new color/size literals); `node scripts/design/inventory.mjs` shows no new literal.
2. Before/after Playwright screenshots (1440 + 390) attached to the PR
   (`npx tsx scripts/design/screenshots.ts`, sample data only, never the live app).
3. Amount color rule (§2) and position numbers (§3) checked on the touched page.
4. No regression in other pages using the same primitive (screenshot all routes).
5. If a new pattern was needed: added to `docs/design/BLUEPRINT.md` and §4 of this skill.
