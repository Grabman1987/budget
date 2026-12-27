# Blueprint: the design rules of the Budget app

Status: approved by the owner (Phase 2 of [`PROGRESS.md`](PROGRESS.md), all proposals D1–D11
accepted). The primitives of §5 exist since Phase 3; no screen uses them yet.

This is the long form of the rules, with reasons and examples. The short form that agents load is
[`.claude/skills/blueprint-design/SKILL.md`](../../.claude/skills/blueprint-design/SKILL.md). Order
of authority: `SPEC.md` → `DESIGN.md` → this document → the skill → Figma "FinanceApp – Blueprint
Design V2". Where this document changes a rule of `DESIGN.md`, `DESIGN.md` is updated in the same
PR. Every number below comes from the Phase 1 audit ([`AUDIT.md`](AUDIT.md)); findings are cited
as F1–F15, deviations from the owner's first draft as V1–V12 (AUDIT §9).

All images are crops of the local app with the synthetic sample ledger (`scripts/db-seed.ts`).

## 1. The idea

The app is a technical drawing of a household's money. A drawing is precise, quiet and complete:
a grid in the background, thin ink lines, every part numbered, every important measure written
directly at the thing it measures. It does not advertise. That gives five habits:

1. **Ink first.** Text, numbers and lines are ink blue on white sheets. Colour is information.
2. **Numbered parts.** Each section of a page has a position number, like the item list of a
   drawing. The user can say "card 3 on Heute" and so can a bug report.
3. **Measures at the object.** A cap, a target or a low point is labelled where it is, with a
   dimension line, not explained in a legend.
4. **One signal.** Red means "act now". If everything negative is red, nothing is.
5. **Same part, same shape.** A period switcher, a status or a page header looks the same on every
   page.

What it is not: gradient hero cards, glass panels, pastel icon bubbles, big rounded corners,
stacked drop shadows, emoji decoration, illustrations.

## 2. Tokens

Astra, the standard design, uses the `astra` block in DESIGN.md. Its generated screen-only
roles follow the active color scheme via `light-dark()`. The shell keeps the shared component
marker and adds `data-budget-astra="2"` for this palette and layout only. See
[the proposal](../redesign/astra/DIRECTION.md) for the comparison.

Tokens are generated from the front matter of [`DESIGN.md`](../../DESIGN.md) by
`npm run tokens -w @budget/ui` into `packages/ui/src/styles/tokens.css`, `scale-tokens.css`, `blueprint-tokens.css` and
`redesign-tokens.css`. Never edit these by hand. A missing token is added to `DESIGN.md` and
documented here.

The existing token names stay (V1). They are used about 6,000 times; renaming them to the draft's
names would be a large diff without a visible gain. The table in the skill maps each draft role to
its token and value.

### 2.1 Colour

| Token                             | Light                  | Dark (from `tokens.css`) | Role                                         |
| --------------------------------- | ---------------------- | ------------------------ | -------------------------------------------- |
| `--ground`                        | `#f2f5f9`              | `#0b3152`                | paper under the grid                         |
| `--surface` / `--surface-2`       | `#ffffff` / `#f6f8fb`  | see file                 | sheet / quiet inner area                     |
| `--ink` / `--ink-2` / `--ink-3`   | `#0b1b33` / `#3a4e6e` / `#4d6a89` | `#eef6fc` / see file | text / secondary / labels and axes |
| `--primary` (= `--line`)          | `#1747a6`              | `#d0f4ff`                | links, focus, selection, main chart line     |
| `--rule` / `--rule-strong`        | `#d3deec` / `#6786ac`  | see file                 | dividers / field borders                     |
| `--red` / `--red-soft`            | `#c42a1f` / 8 % red    | `#ff9586`                | act now                                      |
| `--warning` / `--warning-soft`    | `#8a5300` / `#fff3d6`  | see file                 | due                                          |
| `--on-good-soft` / `--good-soft`  | `#1b5632` / `#dcefe1`  | see file                 | checked, covered                             |
| `--quiet-soft`                    | `#eef1f5`              | see file                 | neutral chip background                      |
| `--plus-ink` / `--minus-ink`      | `#0b7285` / `#b8380a`  | see file                 | direction of a deviation                     |
| `--need` / `--want` / `--future`  | `#1747a6` / `#3d86e0` / `#0c7a86` | see file    | budget classes                               |

Measured contrast (light): `--ink-3` on white 5.62:1, on `--quiet-soft` 4.96:1; every token pair in
use is at least 4.5:1.

Rules:

- Component CSS contains no hex, `rgb()`, `rgba()` or `color-mix()`. The audit found 13 distinct
  colour literals and 58 distinct `color-mix()` expressions (F13, AUDIT §2); each becomes a token or is
  replaced by an existing one. Print CSS uses the same tokens.
- A token is used in its role only. A rule colour is not a text colour.

### 2.2 Type

Two families (V4): Archivo (`--font-ui`) for everything, Barlow Semi Condensed (`--font-tech`) for
uppercase technical labels and chart lettering. All figures are tabular.

| Token                              | Desktop / phone | Role                                   |
| ---------------------------------- | --------------- | -------------------------------------- |
| `--fs-dimension`                   | 56 / 40         | hero figure of a page (`StatHero`)     |
| `--fs-display`                     | 28 / 24         | large figure in a wide card            |
| `--fs-figure`                      | 24 / 22         | stat in a card                         |
| `--fs-headline`                    | 20 / 18         | page title                             |
| `--fs-title`                       | 16 / 17         | card title                             |
| `--fs-body`                        | 15 / 16         | running text, form fields              |
| `--fs-table`                       | 14 / 15         | table cells                            |
| `--fs-measure`                     | 14              | dimension figures in charts            |
| `--fs-meta`                        | 13              | secondary lines                        |
| `--fs-label` / `--fs-chart-label`  | 12              | labels, axis text                      |
| `--fs-revision`                    | 11              | phone tab bar only                     |

- Every heading element gets one of these sizes. Today headings without a class fall back to the
  browser's sizes (17.55, 22.5, 30 px and others, F7); a heading reset in `base.css` fixes all of
  them at once. Done in `design/blueprint-headings`: with zero specificity, `h1` takes
  `--fs-headline`, `h2` `--fs-title`, `h3`–`h6` `--fs-body` (600), `small` `--fs-meta`, `strong`,
  `b` and headings `--fw-strong`, `th` `--fw-semibold`; class and page rules still win.
- Weights: the CSS holds 12 different weights in 553 places (AUDIT §2). Four remain, as tokens:
  `--fw-regular 400`, `--fw-medium 500`, `--fw-semibold 600`, `--fw-strong 640`. 450 → 400;
  520, 550, 560, 580 → 500 or 600 by role; 620, 650, 700 → 640 (done for the 21 literal 620, 650
  and 700 weights outside the inbox).
- The label style: `--font-tech`, `--fs-label`, uppercase, `--tracking-label` (0.06em), `--ink-3`.
  It sits above or beside a value. It is never a kicker above a heading.

### 2.3 Space

Existing scale: 4, 8, 12, 16, 24, 32, 44 px (`--space-xs … --space-section`). The audit found
3,604 spacing literals with 78 distinct values against 506 token uses (AUDIT §2). 2,437 of the literals
are already on the scale and only need the token. Four off-scale values are frequent and
meaningful in dense tables and chips, so they join the scale (V6): 2, 6, 10 and 20 px as
`--space-2`, `--space-6`, `--space-10`, `--space-20`. Everything else folds to the nearest step.

### 2.4 Shape, strokes, shadows

| Token                                        | Value     | Used for                                  |
| -------------------------------------------- | --------- | ----------------------------------------- |
| `--radius-titleblock` / `--radius-stamp`     | 2 / 3 px  | title block, stamps                       |
| `--radius-xs`                                | 4 px      | checkboxes, small marks, chart bars       |
| `--radius-sm`                                | 8 px      | buttons, inputs, selects                  |
| `--radius-sheet`                             | 12 px     | cards, dialogs                            |
| `--radius-pill`                              | 999 px    | `StatusChip` only                         |
| `--radius-round`                             | 50 %      | position numbers, dots                    |
| `--stroke-hairline` / `-measure` / `-active` | 1 / 1.5 / 2 px | rules / chart lines / selected state |

- 122 radius literals exist (AUDIT §2); all map onto these roles. The 23 uses of `1px` become
  `--radius-xs` or 0.
- Shadows: `--card-shadow` for cards, `--shadow` for floating layers. The 19 distinct `box-shadow`
  literals are mostly inset rings used as borders; they become `border` or `outline`.

### 2.5 Motion

State changes use `--t-fast` (160 ms) and `--ease-out`. `--t-panel` (260 ms) is for a panel
entering, `--t-plot` (900 ms) for the first draw of a chart line (V9). Nothing moves under
`prefers-reduced-motion`.

## 3. Amounts and colour

This is the rule users notice first.

| Situation                                                   | Rendering                                         |
| ----------------------------------------------------------- | ------------------------------------------------- |
| Any balance, positive or negative                           | `--ink`, true minus: `−6.753,75 €`                |
| Credit card, loan, overdraft in the sidebar                 | `--ink`, no pill                                  |
| Over budget, coverage missing, over-allocated               | `--red`, with icon or text saying what to do      |
| Account falls below zero before the next secured income     | `--red` on the hero value and the first such date |
| Later values of the same projection                         | `--ink`                                           |
| Deviation from plan or target                               | `--plus-ink` / `--minus-ink` with explicit sign   |
| Income, positive balance                                    | `--ink`, no green                                 |

Don't: negative balances as a signal.

![Sidebar with loan and card balances in red](blueprint/sidebar-red.png)

The sidebar alone produces about 430 of the 455 red amounts in the audit (F2), on every page.
`DESIGN.md` already says these balances are ink (owner decision 05.10.2026), so this is a bug, not
a new rule.

Details:

- The minus is U+2212, never the hyphen (17 hyphen-minus amounts found, F9).
- The sign belongs to the number, the currency follows after a non-breaking space.
- Columns of amounts are right-aligned; a lone hero amount is left-aligned with its label.
- Every amount goes through `Amount`; no local formatting.

## 4. Vocabulary

### 4.1 Position numbers

Do: a circled number, the title, the link to the full view.

![Card head with position number 1, title and link](blueprint/section-head-ok.png)

- 24 px circle (`--space-xl`), hairline in `--line-2`, number in `--fs-label`.
- Reading order, restarting on each page; the order at 390 px equals the order at 1440 px (today
  the phone shows Heute as 3-1-2-4-5, F5).
- Required on Heute, Plan, Konten, Vermögen and every report page. Not in Einstellungen, dialogs
  or the inspector.
- One form. The plain numerals of the report catalogue and the `01 ·` prefixes inside reports are
  replaced (F5).
- Reports use `SectionNumber`, which counts by itself; sections inside a collapsed disclosure carry
  no number.
- A number is not a button. Plan › Monat uses numbered view buttons today; those become plain
  section numbers.

Don't: let the head wrap into the title.

![Card head where a warning link overlaps the title](blueprint/head-overlap.png)

The head of a `SectionCard` is one row: number, title, then the link, which truncates or moves
below the title when it does not fit (F1).

### 4.2 Dimension lines and direct labels

Do: label the low point at the low point.

![Forecast chart with labelled today line, salary date and low point](blueprint/annotation-ok.png)

- Reference lines: 1 px `--line-2`, with end ticks; label in the label style, figure in
  `--fs-measure`.
- A legend only when direct labels would collide.
- Line styles: actual solid 1.5 px, plan and forecast dashed `7 5`, previous period `12 4 2 4`,
  today dotted.
- Hatching marks classes (Wunsch, Zukunft, gebunden) and ranges that have not happened yet.

### 4.3 Title block

The page header has three fixed slots: title left, period and view control in the middle, actions
right. Today the same control has four forms and four positions (F4):

| Now                                                         | Where              |
| ----------------------------------------------------------- | ------------------ |
| ![Month stepper in the topbar](blueprint/period-topbar.png) | Heute, topbar      |
| ![View select and month stepper](blueprint/period-page.png) | Plan, page         |
| ![Range segments](blueprint/period-segment.png)             | Reports, in a card |
| ![Days select](blueprint/period-select.png)                 | Prognose, right    |

Rule: one period control per page, in the `PageHeader` slot. A month is stepped with
`‹ Dezember 2026 ›`; a range is chosen with one segmented control (`1M 3M YTD 1J 3J Alles`); a
view is a dropdown left of the period. Nothing else.

### 4.4 Hero

`StatHero` is label, figure, sub-line, optional warning row, left-aligned at the top of the page.
The label is a card title in sentence case (`--fs-title`), above the figure; with `headingId` it is
the heading of its section. Heute (the figure is a link) and Plan › Monat (the figure opens the
derivation) keep their own element in the same form.

Do:

![Hero figure left-aligned with label](blueprint/hero-left.png)

Don't: a right-aligned hero in a card of its own, as on report pages (F10):

![Report hero aligned to the right](blueprint/hero-right.png)

### 4.5 Status

Four states, one component.

| State      | Text (default) | Icon           | Colours                           | Meaning                        |
| ---------- | -------------- | -------------- | --------------------------------- | ------------------------------ |
| `ok`       | geprüft        | check          | `--on-good-soft` on `--good-soft` | done, covered                  |
| `open`     | offen          | open circle    | `--ink-2` on `--quiet-soft`       | waiting, nothing to do yet     |
| `due`      | fällig         | clock          | `--warning` on `--warning-soft`   | do it soon                     |
| `critical` | (says what)    | warning circle | `--red` on `--red-soft`           | act now                        |

An optional relative time follows the text ("vor 21 Tagen"). Today the same meanings appear as
coloured text, outlined boxes and pills (F15):

| Coloured text                              | Outlined boxes                           | Pills                                     |
| ------------------------------------------ | ---------------------------------------- | ----------------------------------------- |
| ![Status as text](blueprint/status-text.png) | ![Status as boxes](blueprint/status-box.png) | ![Status as pills](blueprint/status-pill.png) |

The draft asks for amber "open" and orange "due" (V3). The only orange in the system is
`--minus-ink`, which means "negative direction" and sits close to red; `DESIGN.md` forbids a
further signal colour. Proposal: `open` is neutral and `due` is amber. The owner decides.

A pill holding an amount (Plan, "verfügbar") is not a status: it stays an `Amount` in a quiet
field, red only under the amount rule.

### 4.6 Actions

- `ActionLink`: navigation, text plus `→`. 100 % of links to a fuller view get the arrow.
- `Button primary`: the one action the page exists for. At most one filled button per page. Today
  `<Button>` is filled by default, 201 of 757 uses pass no variant and nine routes show two or
  three filled buttons (F3):

  ![Header with an outlined button and a filled button](blueprint/primary-three.png)

  The default becomes `secondary`; `primary` is always written out. Done in
  `design/blueprint-buttons`: `Button` defaults to `secondary` (outlined); the 200 uses without a
  variant now name one (152 `primary`: form commits, dialog confirmations, the page's create
  action; 29 `secondary`: retry, discard, pick a file, open the next step; 8 `danger`). Area menus
  such as "+ Investment" on Vermögen follow D1 and are outlined. Toggle groups mark the chosen
  item with `secondary` plus `aria-pressed`, never with a fill.

- "+ Buchung" is the same outlined button in the topbar on every page (today filled on 73 routes
  and outlined on 35, F3). It is global and does not use up the page's primary.
- `ghost`: icon buttons and row actions.
- Destructive actions are `secondary` with red text and a confirmation, never a filled red button
  beside a primary. In code: `variant="danger"`.

## 5. Primitives

All live in `packages/ui/src/components/` and are shown with every state on `/dev/bauteile`.

| Primitive         | Props (sketch)                                                               | Replaces today (AUDIT §5)                                   |
| ----------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `PageHeader`      | `title`, `period?`, `view?`, `actions?`                                      | per-page headers, four period controls                      |
| `StatHero`        | `label?`, `headingId?`, `children`, `sub?`, `warning?`                       | page heroes on Heute, Konten, Vermögen, reports             |
| `SectionCard`     | `no`, `title`, `link?`, `titleAside?`, `density?`, `children`                                           | `PageCard`, report sections, Plan view buttons              |
| `Amount`          | `cents`, `currency?`, `tone?`, `size?`, `signed?`                            | local formatters and colour classes                         |
| `StatusChip`      | `state`, `children?`, `since?`                                               | pills, status boxes, coloured status text                   |
| `ActionLink`      | `to`, `children`                                                             | links with and without arrow                                |
| `Button`          | `variant` (`secondary` default, `primary`, `ghost`, `danger`, `alert`), `size?` | default-filled button                                       |
| `ChartAnnotation` | `kind: reference \| dimension \| callout`, `label`, `value?`                 | per-chart annotation code                                   |

Rules for all of them: only tokens; no `className` escape hatch for colour or size; visible focus
ring; targets at least 32 px with a fine pointer and 44 px on touch (713 elements are below 32 px
today, F6); dark mode from the tokens, nothing extra.

## 6. Layout

- Pages use the full content width (V8, owner decision 05.10.2026), on a 12-column grid with
  24 px gutters. Konten (960 px) and Einstellungen pages (866–900 px) are narrower today for no
  stated reason (F8); Konten becomes full width, forms keep a readable measure inside a full-width
  page.
- The inspector column of Plan is the pattern for detail beside a table.
- Tables: one line per row, figures right-aligned and tabular, head in the label style. In the
  reports one rule in `report-frame.css` sets it for every `thead th` on screen.
- Phone (390 px): same order of sections, inspector below the content, tables as stacked rows,
  nothing clipped at 320 px (holds today).
- Expanders (`<details>` on 93 of 110 routes, F11): no new ones. Existing ones keep working during
  the migration and get one form; whether they go is the owner's call per page. The form: the
  chevron of `base.css` on the left, `--fs-table`, regular, `--ink-2` (hover `--ink`), set once
  in `redesign-controls.css`. Menus and view switches built on `<details>` and collapsible cards
  whose summary is the card title are not expanders and keep their own head.

## 7. Accessibility floor

- Contrast AA for all text including labels and axes.
- State never by colour alone.
- Focus ring: 2 px `--line`, 2 px offset, on every interactive element.
- Targets: 32 px desktop, 44 px touch, never under 24 px (the 16 px checkbox on Plan › Monat is the
  one axe finding).
- Reduced motion respected.
- Not yet verified in a browser: dark mode, keyboard order, screen reader, 200 % zoom (AUDIT §6).

## 8. Definition of done

1. Only tokens and primitives; `check-css-scale.mjs`, the token lint and
   `node scripts/design/inventory.mjs` show no new literal.
2. Before/after screenshots at 1440 and 390 px from the sample ledger
   (`npx tsx scripts/design/screenshots.ts`).
3. Amount rule and position numbers checked on the page.
4. All routes re-shot; no change on pages that were not meant to change.
5. A new pattern is added here and to the skill first.

## 9. Open decisions

Proposals are built into the text above; each needs the owner's yes or a different answer.

| No  | Question                                                                 | Proposal                                                     |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------------------ |
| D1  | "+ Buchung": filled or outlined, and does it count as the page primary?  | outlined everywhere, does not count                          |
| D2  | Red in projections                                                       | hero and first negative period only                          |
| D3  | Where are position numbers required?                                     | Heute, Plan, Konten, Vermögen, reports; not Einstellungen    |
| D4  | Spacing scale                                                            | add 2, 6, 10, 20 px                                          |
| D5  | Expanders                                                                | keep and unify during migration                              |
| D6  | Screenshots in the repo                                                  | only the 14 crops here; `before/` stays local                |
| D7  | State colours: orange for "due"?                                         | `open` neutral, `due` amber, no orange                       |
| D8  | Fixed maximum width (draft) or full width (decision 05.10.2026)?         | full width                                                   |
| D9  | Token names: draft names or existing names?                              | existing names                                               |
| D10 | Weights                                                                  | 400, 500, 600, 640                                           |
| D11 | Motion limit 200 ms                                                      | 160 ms for state; panel 260 ms and chart 900 ms stay         |
