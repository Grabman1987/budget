# Design audit (Phase 1)

State: `main` at `287857201`, redesign on (`VITE_BUDGET_REDESIGN=1`), light theme, synthetic
ledger from `scripts/db-seed.ts`, "today" 17.09.2026. No application code was changed.

The Blueprint style itself (drafting grid, ink lines, dimension chains, tabular figures) is intact
and is not questioned here. The findings are about the same thing being built several ways.

## 1. Scope, method, coverage

| What                | How                                                                                             | Result                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Stylesheet inventory | `scripts/design/inventory.mjs` over `apps/web/src` and `packages/ui/src` (151 CSS files, 44,290 lines, TSX inline styles) | [`inventory/*.tsv`](inventory/) with file and line, clusters in `summary.json` |
| Screenshots         | `scripts/design/screenshots.ts`: crawl from 21 seed routes, one shot per route shape             | 110 route shapes, 1440 px and 390 px, in [`before/`](before/) (`routes.json`) |
| Rendered state      | `scripts/design/audit-dom.ts`: computed styles plus axe (WCAG 2.2 A/AA) on 110 routes, 1440/390, overflow at 320 | [`inventory/dom-audit.json`](inventory/dom-audit.json)                   |
| Visual review       | Read the desktop shots of all main screens and a sample of reports, three phone shots            | Section 4                                                                 |

Convention documents read: `DESIGN.md` (generated tokens, Signal Rule, Rotstift Rule),
`AGENTS.md`, `packages/ui/scripts/check-css-scale.mjs`, the project `CLAUDE.md`.

Coverage by domain (`better-interface`):

| Domain        | Evidence inspected                                                                                         | Result                                |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Accessibility | axe on 110 routes at two widths; target sizes from computed boxes; overflow at 390 and 320 px               | 2 findings (F6, F12)                  |
| Layout        | Screenshots of main screens; page and block widths per route; primary buttons per route; `<details>` counts | 5 findings (F1, F3, F4, F8, F11)      |
| Writing       | `better-writing` is not installed in this environment                                                       | Not reviewed                          |
| Typography    | Rendered font sizes and weights on 110 routes; `base.css`; type tokens                                      | 2 findings (F7, F10)                  |
| Colors        | Token contrast computed for light and dark; colour of every negative amount; 58 `color-mix()` values        | 3 findings (F2, F9, F13)              |
| UI polish     | Radii, shadows, gradients, pills, link arrows from the inventory and the rendered pages                     | 3 findings (F5, F14, F15)             |

Review boundary: light theme only in the browser; dark theme, keyboard walk, screen reader and
200 % zoom were not exercised (see section 6). Prüfen (`apps/web/src/inbox/`) is inventoried and
screenshotted, but its findings are left to the session that is working on it.

## 2. Token inventory

### Token coverage

| Category     | Tokens defined                    | `var()` uses | Hard-coded values                                       | Verdict                                      |
| ------------ | --------------------------------- | ------------ | ------------------------------------------------------- | -------------------------------------------- |
| Colour       | 42 per theme (+7 redesign)        | 4,416        | 31 literals, 13 distinct; plus 83 `color-mix()` (58 distinct) | Literals fine; derived colours uncontrolled |
| Font size    | 12 (`--fs-*`)                     | 1,141        | 3 (inline SVG text); plus browser-default heading sizes | Tokens fine; headings leak (F7)              |
| Font weight  | none                              | 0            | 553 literals, 12 distinct                               | No scale                                     |
| Line height  | 12 (`--lh-*`)                     | 62           | 82 literals, 19 distinct                                | Tokens mostly unused                         |
| Spacing      | 7 (`--space-*`) + `--touch`       | 506 (+280)   | 3,604 literals, 78 distinct                             | Tokens are the exception                     |
| Radius       | 9 (`--radius-*`)                  | 201          | 122 literals, 6 distinct                                | Values on scale, written as literals         |
| Shadow       | 2 (`--card-shadow`, `--shadow`)   | few          | 38 `box-shadow` literals, 19 distinct                   | Used as borders, not elevation               |
| Motion       | `--t-fast`, `--t-panel`, `--t-plot`, `--ease-out` (not in token file) | n/a | 12 distinct durations                    | Not tokenised                                |

Colour and type size are in good shape: the existing guard (`check-css-scale.mjs`) works. The
drift is in everything the guard does not check.

### Colour

- 31 literals. 23 of them are the print stylesheet in
  `apps/web/src/reports/period-report-summary.css` (exact token values written as hex so print
  stays light). `#fff` 7× (`precision.css`, `onepager-report.css`), `#640` 1× (nearest token
  `--warning`, distance 39).
- 83 `color-mix()` calls, 58 distinct mixtures, 13 of them used more than once. Examples:
  `--red` at 8 %, 10 %, 28 % and 50 %; `--want` mixed with `--surface`, `--ink-3`, `--future` and
  `--primary`; `--on-good` at 10/18/22/70/84/90 %. These are untokenised colours in practice.
- Tokens defined but never used: `--good-hover`, `--bad-ink`, `--lh-measure`, `--lh-revision`,
  `--bar-progress-small`. Used once or twice: `--overlay`, `--good-ink`, `--shadow-float`,
  `--primary-hover`.
- `--radius-sm` and `--radius-md` are both 8 px; `--line` equals `--primary`, `--need` equals
  `--primary`, `--rule-strong` equals `--line-2` equals `--field`. Aliases by role are fine, but
  nothing documents which one a component should take.

### Font size and weight

- CSS has no literal font size. Rendered pages still show sizes outside the scale: 17.55 px,
  22.5 px, 30 px, 12.5 px, 10.83 px, 10 px (desktop), 18.72 px, 13.33 px, 32 px, 33.33 px (phone).
  These are browser defaults for `h1`–`h3`, `small` and `button` where no rule sets a size
  (`packages/ui/src/styles/base.css` has no heading reset).
- 12 literal weights: 600 (170×), 500 (93), 650 (83), 620 (65), 400 (52), 640 (40), 560 (30),
  450 (8), 550 (5), 580 (5), 520 (1), 700 (1). `DESIGN.md` names 400, 500, 620, 640, 650. Rendered
  pages add 700 on 2,696 text elements and 900 on 50: default bold of `th`, `strong`, `b`, `h*`.
- Line height: 82 literals, 19 distinct (1.05, 1.1, 1, 1.25, 1.5, 1.3, 1.4, 1.35, 1.2, 1.15, 1.45,
  1.08 and seven px values), against 62 uses of the `--lh-*` tokens.

### Spacing

3,604 literals. 2,437 (68 %) are a scale value written as a literal (`8px` 842×, `12px` 616×,
`4px` 410×, `16px` 360×, `24px` 108×). 1,167 are off the scale:

| Cluster          | Count | Nearest token                 | Reading                                     |
| ---------------- | ----- | ----------------------------- | ------------------------------------------- |
| `6px`            | 238   | `--space-xs` 4 / `--space-sm` 8 | a real step that the scale lacks          |
| `10px`           | 214   | `--space-sm` 8 / `--space-md` 12 | same                                      |
| `2px`            | 115   | none                          | hairline nudge, a real step                 |
| `14px`           | 121   | `--space-md` 12 / `--space-lg` 16 | near-duplicate                           |
| `20px`           | 88    | `--space-lg` 16 / `--space-xl` 24 | a real step that the scale lacks         |
| `18px`, `22px`, `28px` | 106 | 16 / 24                    | near-duplicates                             |
| `1px`, `3px`, `5px`, `7px`, `9px`, `11px` | 118 | 4 / 8 / 12   | optical nudges, mostly near-duplicates      |
| `36px`, `40px`, `48px`, `64px`, `72px`, `88px` | 60 | `--space-gutter` 32 / `--space-section` 44 | layout offsets |

Largest sources: `budget/plan.css` 319, `ledger/ledger.css` 229, `wealth/redesign.css` 153,
`pages/settings-redesign.css` 144, `heute/overview.css` 123, `heute/heute.css` 119,
`packages/ui/src/styles/components.css` 99.

Control heights: `44px` 502×, then 28 (34×), 32 (29), 24 (29), 48 (15), 36 (14), 34 (14),
52 (13), 40 (13), 30 (12), 38 (10), 42 (4). Local variables `--control-height`,
`--control-small-height`, `--field-height`, `--segment-height` exist but are defined per file.

### Radius and shadow

- 122 radius literals, all on the scale except `1px` (23×, token is 2 px): `8px` 39×, `4px` 26×,
  `12px` 23×, `50%` 9×, `999px` 2×. Rendered: 8 px dominates (3,379 elements), 4 px 346, 1 px 286,
  12 px 97. No oversized rounding anywhere.
- 19 distinct `box-shadow` values. Only three are elevation (`--card-shadow`, `--shadow`, one
  literal copy of `--card-shadow` in `shell/precision.css:162`). The rest are inset rings and
  edges used as borders (`inset 0 0 0 1px var(--want)` 4×, `--future` 4×, `--line` 2×,
  `--line-2` 2×, `--good` 2×, `0 0 0 3px var(--tint-2)` 6×). No stacked shadows.
- Gradients: 8 mask fades (scroll edges, sidebar), 3 hatch patterns (`--hatch-*`), the drafting
  grid. No decorative colour gradient, no glass, no blur.

## 3. Findings

Ranked by severity, then reach. "Known" marks a finding the owner had already listed.

| #   | Sev    | Domain        | Location                                                                                                   | Before                                                                                                                                                              | After                                                                                                                              | Why                                                                                                    |
| --- | ------ | ------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| F1  | HIGH   | Layout        | `apps/web/src/heute/heute-page.tsx:485` (card "Fällig"), shot `before/heute-1440.png`                       | The status icon sits on top of the last letter of the heading; "14 Tage" is dropped in compact mode and the warning link starts under the icon                        | Give heading, icon and link their own grid columns (`SectionCard` head: number, title, aside)                                       | Overlapping content at the default desktop width                                                       |
| F2  | HIGH   | Colors        | `apps/web/src/shell/precision.css:526,546,549`, `apps/web/src/shell/account-tree.tsx:219,257`. Known        | Every negative account and group balance in the sidebar is red, on all 110 routes (4 red figures per page in the sample). The same balances are ink on Konten         | Ink with a true minus; red only through the `Amount` primitive when the row needs action                                            | `DESIGN.md:405,640`: red means "act". 455 of 1,535 rendered negative amounts are red, about 430 of them this sidebar |
| F3  | HIGH   | Layout        | `packages/ui/src/components/button.tsx:11` (default `variant = 'primary'`); `apps/web/src/shell/shell.css:610`. Known | 201 of 757 `<Button>` uses have no variant and render filled. 9 app routes show 2–3 filled buttons (`/vermoegen/schulden`, `/vermoegen/portfolio/sparplaene`: 3). "+ Buchung" is filled on 73 routes and outlined on 35, because a `:has()` rule demotes it whenever the page has its own primary | Default variant `ghost`; `primary` must be asked for. One rule for "+ Buchung" (decision D1)                                         | One primary action per view; the same control must not change its weight from page to page             |
| F4  | MEDIUM | Layout        | `apps/web/src/shell/month-switch.tsx`, `apps/web/src/budget/plan-page-frame.tsx`, `apps/web/src/reports/period-quick-select.tsx:108`, `apps/web/src/wealth/price-history.tsx:97`, `apps/web/src/reports/budget-adherence-report.tsx:90`, `apps/web/src/reports/assets-debts-report.tsx:340`. Known | Period and view are set five ways: boxed month stepper in the topbar (Heute), bare chevrons in the page (Plan Monat, Monatsbericht), boxed year stepper (Plan Jahr), segmented `1M 3M YTD 1J 3J Alles` (reports, Vermögen) next to `3 M 6 M 12 M Alle` (Buchungen), native `<select>` "35 Tage" (Prognose, Zahlungen). View switch: dropdown button (Plan, Konten, Vermögen), segmented (Heute), "Bericht wechseln" in the topbar (reports) | One `PeriodControl` with two forms (stepper for one period, segmented for a range) at one place in `PageHeader`; one view switch   | Same task, different control and position on each screen                                               |
| F5  | MEDIUM | UI polish     | `packages/ui/src/components/section-head.tsx:4` (`CircleNumber`), `apps/web/src/reports/report-hub.tsx`, report sections (`01 · Titel`), `apps/web/src/reports/liquidity-report.tsx:485`. Known | Position numbers exist as circled numbers (Heute 1–5, Plan Monat 1–9 as view buttons, Depots report 1–4), as plain numerals (report catalogue 1–16) and as `01 ·` text prefixes (report sections). Konten, Vermögen, Prognose, Schulden have none. On the phone Heute shows the cards in the order 3, 1, 2, 4, 5; the first two Heute cards carry no number | `SectionCard` owns the number; numbering follows visual order; decide where numbers are required (D3)                              | The numbering is the Blueprint signature and currently reads as accidental                             |
| F6  | MEDIUM | Accessibility | `apps/web/src/budget/` plan table checkboxes; unlabelled-class buttons and inputs across the app            | axe: 4 nodes fail WCAG 2.5.8 on `/plan/monat` (checkbox 16×16 px, safe space 23 px). Computed boxes: 304 interactive elements under 24 px and 713 under the 32 px project floor on desktop; 4 under 44 px on the phone | Hit area through padding or a pseudo-element on the shared checkbox and icon button, visible size unchanged                        | 2.5.8 (AA) for the four nodes; the rest breaks the project's own 32 px rule                            |
| F7  | MEDIUM | Typography    | `packages/ui/src/styles/base.css` (no heading, `small`, `strong`, `th` reset)                               | Browser defaults leak: 17.55, 22.5, 30, 12.5, 10.83, 10 px on desktop; weight 700 on 2,696 text elements and 900 on 50, neither in `DESIGN.md`                         | Reset `h1`–`h4`, `small`, `strong`, `b`, `th` in `base.css` to scale tokens; add weight tokens                                      | Sizes and weights outside the scale without anyone having chosen them                                  |
| F8  | MEDIUM | Layout        | `apps/web/src/ledger/overview.css:594,626,670` (`max-width: 960px`), `apps/web/src/pages/profile-settings.css:24` (900 px), settings 866 px. Known | Content width at 1440: 1,148 px on most screens, 960 px on Konten, 866–900 px on Einstellungen, 747 px main column on Heute, 1,124 px on reports. The footer line on Konten runs full width under a 960 px table | One `--page-max` and one narrow measure, both tokens, set by `PageHeader`/page frame                                               | The page edge jumps when switching areas                                                               |
| F9  | MEDIUM | Colors        | Rendered amounts, e.g. `apps/web/src/budget/plan.css` (28 red rules), `apps/web/src/reports/reports-future.css`. Known | Negative amounts render in six colours: ink 839, red 455, ink-2 174, ink-3 41, minus-ink 13, primary 13. 17 use a hyphen instead of U+2212. Prognose colours projected negative balances red (11 of 50), the Plan table every overspent pill (13 of 47), Budgettreue 12 of 32 | `Amount` primitive: ink and true minus by default, `tone="act"` for red; decide projected balances (D2)                             | Red loses its meaning when ordinary outflows and balances carry it                                     |
| F10 | MEDIUM | Typography    | Table heads across the app (66 `th` rules, 36 `text-transform: uppercase`); hero figures                   | Column heads are uppercase technical labels on some tables and mixed-case on others, on the same page (Prognose 22/8, Schulden 21/24, Konten 5/13, Plan Jahr 0/80). Hero figure left-aligned with label above (Konten, Vermögen, Prognose, Plan) and right-aligned with label below (all reports, `report-frame.css:72`); decimals of one report hero render larger and lighter than the integer part (`before/reports_vermoegen-schulden-1440.png`) | One table-head style; `StatHero` with one alignment and one decimals rule                                                          | The same element reads differently per screen                                                          |
| F11 | MEDIUM | Layout        | 93 of 110 routes use `<details>`; `/einstellungen/konten` 15, `/vermoegen/schulden` 13, `/plan/monat` 11, `/plan/jahr` 9 | Expanders carry tables and explanations ("Tabelle anzeigen", "Berechnung und Einordnung", "Grundlage und Szenarien"), in three visual forms (bare row, card row, chevron right) | Out of scope for a pure restyle; list per screen in Phase 4 and decide (D5)                                                        | Conflicts with the owner's rule "no expanders"; at least the form should be one                        |
| F12 | MEDIUM | Accessibility | `apps/web/src/wealth/redesign-overview.tsx:95`, shot `before/vermoegen-390.png`                             | On the phone the task text is cut with an ellipsis ("Aktien Welt 1.900,00 € unter …") beside the button                                                              | Let the row wrap to two lines on the phone                                                                                         | Truncated content; whether the full text is reachable elsewhere was not verified                       |
| F13 | MEDIUM | Colors        | 83 `color-mix()` calls, e.g. `budget/plan.css`, `reports/spending-reports.css`, `packages/ui/src/styles/charts.css` | 58 distinct derived colours outside the tokens                                                                                                                      | Name the recurring ones (soft red, chart tints, ring colours) as tokens; the lint rule then forbids new `color-mix()` outside tokens | Untokenised colour, invisible to the current guard                                                     |
| F14 | LOW    | UI polish     | Links: `→` suffix 62× in TSX, `›` 54×, `←` 5×, `▸` 1×; e.g. `apps/web/src/wealth/redesign-overview.tsx`, `apps/web/src/heute/heute-page.tsx`. Known | Navigation links appear as underlined with `→` ("Alle →"), underlined without ("Details", "Kennzahlen"), with a leading arrow ("→ Vermögensreport"), with the arrow in the middle ("Schuldenverlauf → Vermögensreport"), as bold text without underline ("Konten →" in table rows) and as buttons ("Wiederkehrende Zahlung anlegen") | `ActionLink`: navigation only, trailing `→`, one weight                                                                            | Readers cannot tell link, action and data drill-down apart                                             |
| F15 | LOW    | UI polish     | 70+ status class families (`.kstatus-*`, `.ov-status`, `.sr-status`, `.mr-status`, `.bk-status`, `.xp-status`, `.alloc-status`, `.pill`, `.chip`, `.stamp`, `.review-pill`, …). Known | Status shows as icon plus amber text ("fällig"), outlined rectangle ("Konditionen prüfen", "laufend ausgeglichen"), mint or amber pill with amount (Plan), plain text ("vollständig"), dashed circle, clock icon | `StatusChip` with four states (ok, offen, fällig, kritisch); amount pills in Plan stay a separate primitive                        | Same state, six looks                                                                                  |

Not counted as findings, but recorded:

- Chart annotations (known): labels are set in the technical face in most charts, but placement
  differs (end-of-line label "Deckel", value below the point "191,01 € Tiefststand", label above
  the plot "Plan bis heute"), and two collide with marks: "Tiefpunkt 1.617,00 €" over the "Heute"
  line on the account page (`before/konten_detail-1440.png`) and "85 Tsd." over the last bar of
  the wealth report. Axis units differ ("4 Tsd.", "90 Tsd. €", "8 000", "56.810 €"). This becomes
  the `ChartAnnotation` primitive.
- Microcopy contrast (known): not confirmed as a contrast failure in light mode. Every token pair
  measures at or above 4.5:1 (`--ink-3` 5.62 on surface, 5.14 on ground, 4.96 on `--quiet-soft`),
  and axe reports no contrast violation on any of the 110 routes. What makes the small print weak
  is size: 12 px is the second most common size on screen (7,021 text elements), 10–11 px exists,
  and 20 rules lower opacity to 0.35–0.72 (for example `reports/month-report.css:17`,
  `reports/spending-reports.css:245`). Dark mode was not rendered.
- `/reports` shows Vermögen (known): not reproduced. `/reports` renders the catalogue. Related and
  confirmed: `/vermoegen/nettovermoegen?ansicht=analyse` and `/vermoegen/portfolio/kennzahlen`
  redirect into `/reports/…`, where the navigation switches to Reports, and `/vermoegen/portfolio`
  renders the same overview as `/vermoegen`. The owner should say which case was meant.
- Reports have a second page title inside the page ("Reports", "Ausgabenanalyse") in addition to
  the topbar title; other areas only use the topbar. `h1` is the month on Plan ("September 2026")
  and the area on Konten sub-pages.
- Category icons are emoji glyphs (`packages/ui/src/styles/emoji.css`). They are data chosen by the
  user, not decoration, so the "no emoji" rule does not apply as written; Phase 2 should say so.
- Phone full-page shots show the tab bar and the floating "+" in the middle of the image. That is
  how a fixed element is captured, not a defect.

## 4. Screen by screen

| Screen                 | Shot                                   | Notes                                                                                                                                                                             |
| ---------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Heute                  | `heute-1440`, `heute-390`              | F1 (overlap). Hero and Nettovermögen without number, cards 1–5 with; phone order 3-1-2-4-5 (F5). Red: hero, sidebar, one task row. Links: "Pace →", "Alle →", "Details" (F14). Month stepper lives in the topbar only here (F4). |
| Plan · Monat           | `plan_monat-1440`                      | Two filled buttons ("+ Buchung", "Geld verteilen"). View buttons 1–3 look like position numbers. 13 red pills. 11 expanders. 16 px checkboxes (F6). Bare chevron stepper.          |
| Plan · Jahr            | `plan_jahr-1440`                       | "Ereignis planen" filled, "+ Buchung" outlined. Boxed year stepper. Table head mixed-case, amounts without €, unlike every other table.                                           |
| Plan · Zahlungen       | `plan_erwartet-1440`                   | "+ Zahlung" filled, "+ Buchung" outlined. Three native selects in a row. Empty state offers a second, button-like action.                                                         |
| Plan · Prognose        | `plan_prognose-1440`                   | Three table-head styles and three heading sizes on one page; numeric columns left-aligned in the first table, right-aligned in the last. Red on projected balances (D2).           |
| Konten                 | `konten-1440`                          | Content 960 px wide (F8). Balances ink here, red in the sidebar next to it (F2). Status "fällig" as amber text with icon.                                                          |
| Konten · Buchungen     | `konten_buchungen-1440`                | Toolbar and filter card do not share a row height; a blank band appears left of the filter card. Second range control `3 M 6 M 12 M Alle`.                                          |
| Konto                  | `konten_detail-1440`                   | Saldo column is two lines per row (balance and limit), against the one-line rule. Chart label collides with the "Heute" line.                                                      |
| Vermögen               | `vermoegen-1440`, `vermoegen-390`      | "+ Investment" filled, "+ Buchung" outlined; on the phone a filled button plus the floating "+". "Als Nächstes" without numbers, half-empty card. Leading-arrow link.              |
| Vermögen · Schulden    | `vermoegen_schulden-1440`              | Three filled buttons. Status as outlined rectangles. 13 expanders. Footer links in two sizes.                                                                                     |
| Reports                | `reports-1440`                         | Catalogue numbered 1–16 in plain numerals. Double title.                                                                                                                           |
| Report pages           | `reports_ausgaben-1440`, `reports_vermoegen-schulden-1440`, `reports_onepager-1440` | Hero right-aligned with label below. Sections numbered `01 ·`. Range control inside the page. Table rows 60 px high in the wealth report, 44 px elsewhere.          |
| Einstellungen          | `einstellungen_konten-1440` and others | 866–900 px measure. Up to 15 expanders per page. Two filled buttons on Datenquellen, Kontakte, Export.                                                                             |
| Prüfen                 | `konten_pruefen-1440`                  | Captured, not reviewed (in work elsewhere).                                                                                                                                        |
| Bauteile (dev gallery) | `dev_bauteile-1440`                    | Exists at `/dev/bauteile` (e2e build only): the natural home for the Phase 3 primitives.                                                                                           |

## 5. What the planned primitives would replace

| Primitive         | Exists today as                                                                 | Gap                                                                    |
| ----------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `PageHeader`      | `apps/web/src/shell/page-header.tsx` (topbar) plus per-area toolbars            | Period, view and page action have no fixed slot; reports add their own |
| `StatHero`        | `.hero-kpi` (`shell/precision.css`), report answer (`reports/report-frame.css`) | Two alignments, two label positions                                    |
| `SectionCard`     | `SectionHead` + `CircleNumber` (27 files), `PageCard` (2 files), plain `.card`  | Number optional and unordered; head layout not shared (F1)             |
| `Amount`          | `formatEuro` plus ad-hoc classes (`is-neg`, `negative`, `minus`, `is-over`, `bad`, `debt`, …) | No single place decides colour and sign                    |
| `StatusChip`      | `Stamp` (1 use) and 70+ CSS families                                            | No shared component in use                                             |
| `ActionLink`      | `AppLink` with hand-written arrows                                              | Arrow and weight are per call site                                     |
| `ChartAnnotation` | per-chart SVG text                                                              | No shared placement or unit rule                                       |

## 6. Verification

Passed or measured:

- `node scripts/design/inventory.mjs`: 31 colour, 3 font-size, 3,604 spacing, 122 radius,
  67 shadow/gradient and 553 font-weight literals.
- `npx tsx scripts/design/screenshots.ts`: 110 route shapes, 220 images, exit 0.
- `npx tsx scripts/design/audit-dom.ts`: 110 routes. axe (wcag2a, wcag2aa, wcag21aa, wcag22aa): one
  rule violated, `target-size`, 4 nodes on 2 routes. No horizontal overflow at 1440, 390 or 320 px
  on any route.
- Contrast of token pairs computed from the declared values, light and dark: all text tokens at or
  above 4.5:1 on `--surface`, `--ground`, `--surface-2`; `--line-2` and `--want` (3.3–3.8:1) are
  used for text in 2 rules only (`shell/shell.css:61`, `styles.css:273`).

Not verified:

- Dark theme in the browser, keyboard order and focus rings, screen-reader names, 200 % zoom,
  reduced-motion behaviour, RTL.
- Wording (`better-writing` unavailable).
- The Figma file "FinanceApp – Blueprint Design V2": no file link was available, so tokens were not
  compared against it.
- Empty, loading and error states: only what the seed data produces was captured.
- The live app: by rule no screenshots of real data.

## 7. Verdict

`Block`: F1, F2 and F3 are HIGH. Writing is not reviewed. None of the three needs a new design;
all are solved by the Phase 3 primitives (`SectionCard`, `Amount`, `Button` default).

## 8. Decisions needed before Phase 2

- **D1 "+ Buchung" and the page action.** Today "+ Buchung" gives way when a page has its own
  primary. The draft rules say both "at most one primary per page" and "+ Buchung the same
  everywhere". Proposal: "+ Buchung" is always the same outlined topbar button and never counts as
  the page primary; a page may have one filled action of its own.
- **D2 Red on projected values.** Is a projected negative balance (Prognose, "Frei bis Gehalt")
  a reason to act, and therefore red? Proposal: yes for the hero and for the first month that
  goes negative, ink for the rest of the column.
- **D3 Where position numbers are required.** Proposal: every `SectionCard` on Heute, Plan,
  Konten, Vermögen and report pages, numbered in reading order per page; none in Einstellungen and
  dialogs.
- **D4 Spacing scale.** Add 2, 6, 10 and 20 px as tokens (they are used 655 times), or fold them
  into 4/8/12/16/24? Proposal: add 2, 6, 10, 20; fold everything else.
- **D5 Expanders.** Keep them during the migration (Phase 4 says "no logic changes") and give
  them one form, or remove them screen by screen?
- **D6 Screenshots in the repository.** `docs/design/before/` is 49 MB (220 PNG). Commit them,
  or keep them local and commit only a reduced set for `BLUEPRINT.md`?
- The owner's `blueprint-design/SKILL.md` draft and the Figma link are needed to start Phase 2.

## 9. Deviations from the owner's skill draft, with reasons

Phase 2 took the owner's `blueprint-design/SKILL.md` draft as the basis. The points below differ
from the draft. Each is a proposal until the owner confirms it; the rules of the draft that are not
listed here are unchanged.

| No  | Draft                                                              | Spec                                                                                         | Reason                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | Token names `--paper`, `--ink-muted`, `--accent`, `--state-*`, …   | Existing names stay (`--ground`, `--ink-2/-3`, `--primary`, `--red`, …), with a role mapping | Tokens are generated from `DESIGN.md` and used about 6,000 times in 151 CSS files. A rename is a repo-wide diff with no visible change and a conflict with every open branch.                      |
| V2  | Source of truth: BLUEPRINT → skill → Figma                         | `SPEC.md` → `DESIGN.md` → BLUEPRINT → skill → Figma                                          | `AGENTS.md` makes `SPEC.md` and `DESIGN.md` binding, and the token generator reads `DESIGN.md`. BLUEPRINT changes `DESIGN.md` in the same PR instead of contradicting it.                         |
| V3  | `--state-open` amber, `--state-due` orange                         | `open` neutral (`--ink-2` on `--quiet-soft`), `due` amber (`--warning`), no orange state     | `DESIGN.md` (Signal Rule) allows no further signal colour. The only orange, `--minus-ink`, means "negative direction" (owner decision 14.10.2026) and is close in hue to `--red`. Open decision D7. |
| V4  | One sans family                                                    | Archivo plus Barlow Semi Condensed for technical labels                                      | Both are in use and defined in `DESIGN.md`; the label face is part of the drawing look.                                                                                                            |
| V5  | Six sizes `--fs-micro … --fs-hero`                                 | The existing role tokens (`--fs-label … --fs-dimension`)                                     | All sizes already come from tokens (3 literals). The problem found is browser-default heading sizes (F7), not the scale.                                                                           |
| V6  | `--space-1 … --space-8`, 4 px base                                 | Existing names plus 2, 6, 10, 20 px                                                          | 655 uses of these four values in dense rows and chips (§2). A strict 4 px base would loosen every table. Open decision D4.                                                                         |
| V7  | `--radius-sm`, `--radius-md`, nothing rounder                      | Existing roles: 2, 3, 4, 8, 12 px, pill for status, round for numbers                        | `DESIGN.md` sets cards to 12 px and controls to 8 px; pills are reserved for status. "Nothing rounder than 12 px on a rectangle" keeps the intent.                                                 |
| V8  | Fixed max content width                                            | Full width, forms and text narrower                                                          | Owner decision 05.10.2026 ("Volle Breite", `--page-max: none`). Open decision D8.                                                                                                                  |
| V9  | Motion ≤ 200 ms                                                    | 160 ms for state changes; 260 ms panel and 900 ms chart draw stay                            | Both longer tokens exist and are tied to one use each; shortening the chart draw is a visible change outside this task. Open decision D11.                                                         |
| V10 | Positive deviations in `--state-ok`                                | `--plus-ink` / `--minus-ink`                                                                 | Owner decision 1A (14.10.2026): signed deviations have their own pair, separate from state colours.                                                                                                |
| V11 | `--ink` for the primary button                                     | `--primary` (blueprint blue)                                                                 | Existing design; ink buttons would be a new look.                                                                                                                                                  |
| V12 | No emoji                                                           | No emoji as decoration; category icons stay                                                  | Category icons are user data in monochrome Noto Emoji (`DESIGN.md`).                                                                                                                               |

Additions that the draft does not mention and the audit makes necessary: four font-weight tokens
(§2: 12 weights in 553 places), `--tracking-label`, the ban on `color-mix()` outside token files
(F13), a heading reset (F7), `Button` without a filled default (F3), and the rule that position
numbers keep their order on the phone (F5).

Not done in Phase 2: comparison with the Figma file. Only a local `.fig` export exists; the
figma.com link is needed to read it.
