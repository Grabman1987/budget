# Astra route coverage

[Direction and comparisons](DIRECTION.md) · [Router](../../../apps/web/src/router.tsx) · [Page definitions](../../../apps/web/src/nav/pages.ts) · [Report IDs](../../../apps/web/src/reports/report-hub-model.ts)

The 54 rows in the [October inventory](../00-bestand.md) include two dynamic report patterns. The tables expand `/reports/$reportId` into the 17 current reports and `/reports/gruppe/$slug` into all five groups. They also include the later overview, contact and payee settings, bookmark redirects, the comparison alias, and six development routes. A dialog or alternate view with a query string is an additional check of its parent route.

The list has 144 checks including alternate states, dialogs and redirects. A route can appear more than once.

**Checked** means a local synthetic Chromium capture at 1440 × 900 and 390 × 844 in light and dark, with the clock and server on 17 September 2026. Each viewport check records the destination, rendered page or dialog, document width, and uncaught errors. Dynamic paths use sample records, including a world fund, a savings plan, a checking account, a contact and a valuation warning. Redirects use the destination's layout. Inner scrolling in wide comparison tables is intentional. This is a presentation review. No financial operation was submitted.

Standalone checks use synthetic signed-out and first-run auth responses, an unknown URL and a simulated offline start. The contact list uses delayed, empty and failed local responses to exercise the shared states. Both upload dialogs stop before file selection. The development pages exercise shared tokens only. These checks cover representative states, not every possible data combination.

## Picture review

The [Astra pictures](DIRECTION.md#compare) for capture, trade, wealth, both plans, accounts, spending analysis, the wealth report, data sources and Prüfen use the sample ledger at 1440 × 900 and 390 × 844 in both themes. The two phone reports show the spending changes and the net worth chart in detail. The earlier long-label pairs below remain a record of the first review.

At 390 px, account and group rows measure 48 px and their amounts end at x = 312. The year plan gives event names a 44 px target and wraps long names with their dates. The distribution bar has 16 px margins. The settings tabs use the space normally reserved for capture. On Prüfen the grid now fills the viewport even with a short list.

On desktop, capture has a 24 px gap and matching label styles. Trade uses the shared select arrows. Wealth suggestions wrap, and the valuation marker stays beside the investments total. Both chart annotations use a surface-coloured outline. Spending changes show their sign under “Änderung”. A report can omit a summary when the same metric is already in its heading. Comparisons, warnings, extra figures and progress messages remain visible.

## December review with long labels

These pairs compare Astra at `8159c85d` with the revised preview. Both use the local sample ledger on 17 September 2026. Browser-only overrides add two overdrawn accounts, a category beginning with an emoji and a bracketed suffix, a long security and payment account, a payment due tomorrow and five-digit amounts. The individual overrides stress layout independently, so the displayed totals and history need not reconcile. No data was written to the ledger.

The review used Chromium at 1280, 1362, 1440 and 1920 × 900 and a 390 × 844 touch viewport, each in light and dark. The tree was 325 CSS px on desktop, with additional 360 px checks at 1280 and 1362. The 1362 captures used a device scale factor of 1.25. The single-month table with the overview open measured 586/586 px at 1280 and 648/648 px at 1362 with the widest tree (client/scroll width). At 1362 with a 325 px tree it measured 673/673 px. Multi-month comparison retains horizontal scrolling.

| Review scene | Light | Dark |
| --- | --- | --- |
| Plan, 1280 with widest tree | [Before](screens/findings/plan-wide-before-1280-light.png) · [After](screens/findings/plan-wide-after-1280-light.png) | [Before](screens/findings/plan-wide-before-1280-dark.png) · [After](screens/findings/plan-wide-after-1280-dark.png) |
| Plan, 1362 with widest tree | [Before](screens/findings/plan-wide-before-1362-light.png) · [After](screens/findings/plan-wide-after-1362-light.png) | [Before](screens/findings/plan-wide-before-1362-dark.png) · [After](screens/findings/plan-wide-after-1362-dark.png) |
| Plan, month, 1362 | [Before](screens/findings/plan-before-1362-light.png) · [After](screens/findings/plan-after-1362-light.png) | [Before](screens/findings/plan-before-1362-dark.png) · [After](screens/findings/plan-after-1362-dark.png) |
| Account, tree and low point, 1362 | [Before](screens/findings/konto-before-1362-light.png) · [After](screens/findings/konto-after-1362-light.png) | [Before](screens/findings/konto-before-1362-dark.png) · [After](screens/findings/konto-after-1362-dark.png) |
| Invested value and deposits, 1362 | [Before](screens/findings/wealth-before-1362-light.png) · [After](screens/findings/wealth-after-1362-light.png) | [Before](screens/findings/wealth-before-1362-dark.png) · [After](screens/findings/wealth-after-1362-dark.png) |
| Wealth report figures, 1362 | [Before](screens/findings/report-before-1362-light.png) · [After](screens/findings/report-after-1362-light.png) | [Before](screens/findings/report-before-1362-dark.png) · [After](screens/findings/report-after-1362-dark.png) |
| Net worth changes, 1362 | [Before](screens/findings/bridge-before-1362-light.png) · [After](screens/findings/bridge-after-1362-light.png) | [Before](screens/findings/bridge-before-1362-dark.png) · [After](screens/findings/bridge-after-1362-dark.png) |

| Screen | 1440 light | 1440 dark | 390 light | 390 dark |
| --- | --- | --- | --- | --- |
| Plan, month | [Before](screens/findings/plan-before-1440-light.png) · [After](screens/findings/plan-after-1440-light.png) | [Before](screens/findings/plan-before-1440-dark.png) · [After](screens/findings/plan-after-1440-dark.png) | [Before](screens/findings/plan-before-390-light.png) · [After](screens/findings/plan-after-390-light.png) | [Before](screens/findings/plan-before-390-dark.png) · [After](screens/findings/plan-after-390-dark.png) |
| Account, tree and low point | [Before](screens/findings/konto-before-1440-light.png) · [After](screens/findings/konto-after-1440-light.png) | [Before](screens/findings/konto-before-1440-dark.png) · [After](screens/findings/konto-after-1440-dark.png) | [Before](screens/findings/konto-before-390-light.png) · [After](screens/findings/konto-after-390-light.png) | [Before](screens/findings/konto-before-390-dark.png) · [After](screens/findings/konto-after-390-dark.png) |
| Invested value and deposits | [Before](screens/findings/wealth-before-1440-light.png) · [After](screens/findings/wealth-after-1440-light.png) | [Before](screens/findings/wealth-before-1440-dark.png) · [After](screens/findings/wealth-after-1440-dark.png) | [Before](screens/findings/wealth-before-390-light.png) · [After](screens/findings/wealth-after-390-light.png) | [Before](screens/findings/wealth-before-390-dark.png) · [After](screens/findings/wealth-after-390-dark.png) |
| Wealth report figures | [Before](screens/findings/report-before-1440-light.png) · [After](screens/findings/report-after-1440-light.png) | [Before](screens/findings/report-before-1440-dark.png) · [After](screens/findings/report-after-1440-dark.png) | [Before](screens/findings/report-before-390-light.png) · [After](screens/findings/report-after-390-light.png) | [Before](screens/findings/report-before-390-dark.png) · [After](screens/findings/report-after-390-dark.png) |
| Net worth changes | [Before](screens/findings/bridge-before-1440-light.png) · [After](screens/findings/bridge-after-1440-light.png) | [Before](screens/findings/bridge-before-1440-dark.png) · [After](screens/findings/bridge-after-1440-dark.png) | [Before](screens/findings/bridge-before-390-light.png) · [After](screens/findings/bridge-after-390-light.png) | [Before](screens/findings/bridge-before-390-dark.png) · [After](screens/findings/bridge-after-390-dark.png) |
| Heute | [Before](screens/findings/heute-before-1440-light.png) · [After](screens/findings/heute-after-1440-light.png) | [Before](screens/findings/heute-before-1440-dark.png) · [After](screens/findings/heute-after-1440-dark.png) | [Before](screens/findings/heute-before-390-light.png) · [After](screens/findings/heute-after-390-light.png) | [Before](screens/findings/heute-before-390-dark.png) · [After](screens/findings/heute-after-390-dark.png) |
| Positions | [Before](screens/findings/positions-before-1440-light.png) · [After](screens/findings/positions-after-1440-light.png) | [Before](screens/findings/positions-before-1440-dark.png) · [After](screens/findings/positions-after-1440-dark.png) | [Before](screens/findings/positions-before-390-light.png) · [After](screens/findings/positions-after-390-light.png) | [Before](screens/findings/positions-before-390-dark.png) · [After](screens/findings/positions-after-390-dark.png) |
| Payments | [Before](screens/findings/payments-before-1440-light.png) · [After](screens/findings/payments-after-1440-light.png) | [Before](screens/findings/payments-before-1440-dark.png) · [After](screens/findings/payments-after-1440-dark.png) | [Before](screens/findings/payments-before-390-light.png) · [After](screens/findings/payments-after-390-light.png) | [Before](screens/findings/payments-before-390-dark.png) · [After](screens/findings/payments-after-390-dark.png) |
| Contacts | [Before](screens/findings/contacts-before-1440-light.png) · [After](screens/findings/contacts-after-1440-light.png) | [Before](screens/findings/contacts-before-1440-dark.png) · [After](screens/findings/contacts-after-1440-dark.png) | [Before](screens/findings/contacts-before-390-light.png) · [After](screens/findings/contacts-after-390-light.png) | [Before](screens/findings/contacts-before-390-dark.png) · [After](screens/findings/contacts-after-390-dark.png) |

A separate pass examined headers and chart keys across 83 sample routes and views. Kontakte and Freiheit repeated the area title. The Plan income and envelope detail headers still carry month controls and income information. The investment legend now uses a solid value line, dashed paid-in line and hollow deposit marks. Debt keys follow the dashed outlines below zero. The audit also covered paired bars, contribution and performance series, forecast and normal-month keys. The audit used available sample states, so it cannot establish every combination of optional series or currencies.

| Additional detail | 1362 light | 1362 dark | 390 light | 390 dark |
| --- | --- | --- | --- | --- |
| Debt marks | [After](screens/findings/debt-after-1362-light.png) | [After](screens/findings/debt-after-1362-dark.png) | [After](screens/findings/debt-after-390-light.png) | [After](screens/findings/debt-after-390-dark.png) |
| Prüfen with synthetic bank candidates | [After](screens/findings/review-after-1362-light.png) | [After](screens/findings/review-after-1362-dark.png) | [After](screens/findings/review-after-390-light.png) | [After](screens/findings/review-after-390-dark.png) |
| Freiheit | [Before](screens/findings/freedom-before-1362-light.png) · [After](screens/findings/freedom-after-1362-light.png) | [After](screens/findings/freedom-after-1362-dark.png) | [After](screens/findings/freedom-after-390-light.png) | [After](screens/findings/freedom-after-390-dark.png) |

On wide screens Prüfen keeps the recipient, date and source together. A differing original bank description keeps a second line. Phones retain separate lines for projected balances, position details and payment metadata. Long names are visually shortened while their full text remains in the document. The Freiheit before image comes from the route audit without the overdraft overrides.

## Switch isolation

For the first review I compared the seven original scenes at both widths and both themes, separately for builds with `VITE_BUDGET_REDESIGN=0` and `1`, with no Astra parameter or stored selection. Chromium used the seeded ledger, de-AT, fixed time 08:30 CEST, reduced motion and disabled screenshot animations. I waited for network idle and fonts, compared PNG bytes against the files from `fdec7633`, then decoded equal-sized images to RGB and counted all pixels with any channel difference, with zero tolerance.

- Original comparison against `3c2f46657` — 28/28 On and 27/28 Off identical. [Prüfen, Off, desktop light](screens/pruefen/off-1440-light.png) differed at ten pixels, x 276–277 and y 377–379, 418–420 and 491–493. They follow the rounded left borders of the segment control and its information control. Maximum absolute RGB differences were 1/2/1 out of 255. The geometry and text matched. The location and magnitude suggest rounding in edge antialiasing. A screenshot cannot establish the renderer's internal cause.
- Intermediate builds after the review fixes — 28/28 On and 26/28 Off pixel-identical. The same ten pixels recurred in two captures of Prüfen. [Capture, Off, desktop dark](screens/erfassen/off-1440-dark.png) also had four pixels at the lower right curve of the note field (x 698–700, y 627–628), at most one level per channel. Both differences disappeared on the final build.
- Final check after all six groups — 28/28 On and 27/28 Off byte-identical. [Plan, Off, phone light](screens/plan/off-390-light.png) had eight pixels differing by one level at the lower button corners of the allocation strip (x 26–250, y 308–309). A second capture of Plan, Prüfen and Capture on that same Off build matched the original files in all 12 cases. The changing locations support the edge-rasterization explanation. The evidence covers content and layout in these scenes only. No Linux baselines were written.

## Review

| Route | View | Status |
| --- | --- | --- |
| `/` | Page | Checked |
| `/konten/pruefen` | Page | Checked |

## 1. Vermögen

| Route | View | Status |
| --- | --- | --- |
| `/vermoegen` | Page | Checked |
| `/vermoegen/freiheit` | Page | Checked |
| `/vermoegen/nettovermoegen` | Redirect to overview | Checked |
| `/vermoegen/portfolio` | Page | Checked |
| `/vermoegen/portfolio/allokation` | Page | Checked |
| `/vermoegen/portfolio/instrument/$id` | Page | Checked |
| `/vermoegen/portfolio/instrument/sec-etfw?handel=neu` | Trade dialog | Checked |
| `/vermoegen/portfolio/kennzahlen` | Redirect to portfolio report | Checked |
| `/vermoegen/portfolio/positionen` | Page | Checked |
| `/vermoegen/portfolio/positionen?ansicht=aktivitaeten` | Trades | Checked |
| `/vermoegen/portfolio/sparplaene` | Page | Checked |
| `/vermoegen/portfolio/sparplan/$id` | Page | Checked |
| `/vermoegen/schulden` | Page | Checked |

## 2. Konten

| Route | View | Status |
| --- | --- | --- |
| `/konten` | Page | Checked |
| `/konten/$id` | Page | Checked |
| `/konten/acc-giro?pruefen=reconcile` | Reconciliation dialog | Checked |
| `/konten/buchungen` | Page | Checked |
| `/konten/kontakte` | Page | Checked |
| `/konten/kontakte?verlauf=1` | All contacts | Checked |
| `/konten/kontakte/$id` | Page | Checked |
| `/konten/posteingang` | Redirect | Checked |
| `/konten/posteingang/$id` | Redirect | Checked |
| `/konten/pruefen/$id` | Page | Checked |
| `/suche` | Page | Checked |

## 3. Plan

| Route | View | Status |
| --- | --- | --- |
| `/einstellungen/kategorien` | Page | Checked |
| `/einstellungen/kategorien/$id` | Page | Checked |
| `/einstellungen/regelwerk` | Page | Checked |
| `/einstellungen/regelwerk/$code` | Page | Checked |
| `/einstellungen/zuordnung` | Page | Checked |
| `/heute/details/$kind` | Page | Checked |
| `/monatsabschluss/$month` | Page | Checked |
| `/plan` | Redirect | Checked |
| `/plan/erwartet` | Page | Checked |
| `/plan/erwartet?ansicht=all` | All payments | Checked |
| `/plan/erwartet?ansicht=contracts` | Contracts | Checked |
| `/plan/erwartet/$id` | Page | Checked |
| `/plan/erwartet/einnahmen` | Page | Checked |
| `/plan/jahr` | Page | Checked |
| `/plan/monat` | Page | Checked |
| `/plan/monat/einnahmen` | Page | Checked |
| `/plan/monat/envelope/$id` | Page | Checked |
| `/plan/prognose` | Page | Checked |
| `/plan/sparziele` | Page | Checked |
| `/plan/sparziele/$id` | Page | Checked |

## 4. Reports

| Route | View | Status |
| --- | --- | --- |
| `/reports` | Page | Checked |
| `/reports/abos` | Report | Checked |
| `/reports/ausgaben` | Report | Checked |
| `/reports/ausgaben?darstellung=empfaenger` | Report view | Checked |
| `/reports/ausgaben?darstellung=kategorien` | Report view | Checked |
| `/reports/budgettreue` | Report | Checked |
| `/reports/cashflow` | Report alias | Checked |
| `/reports/cashflow-verlauf` | Report alias | Checked |
| `/reports/einnahmen` | Report alias | Checked |
| `/reports/einnahmen-ausgaben` | Report | Checked |
| `/reports/einnahmen-ausgaben?darstellung=normalmonat` | Report view | Checked |
| `/reports/einnahmen-ausgaben?darstellung=projekte` | Report view | Checked |
| `/reports/einnahmen-ausgaben/buchungen` | Page | Checked |
| `/reports/empfaenger` | Report alias | Checked |
| `/reports/explorer` | Report | Checked |
| `/reports/finanzcheck` | Report alias | Checked |
| `/reports/gehalt` | Report | Checked |
| `/reports/geldfluss` | Report | Checked |
| `/reports/gesamttabelle` | Report alias | Checked |
| `/reports/gesamtuebersicht` | Report alias | Checked |
| `/reports/gruppe/ausgaben` | Group | Checked |
| `/reports/gruppe/monat` | Group | Checked |
| `/reports/gruppe/portfolio` | Group | Checked |
| `/reports/gruppe/ueberblick` | Group | Checked |
| `/reports/gruppe/zukunft` | Group | Checked |
| `/reports/inflation` | Report | Checked |
| `/reports/jahresansicht` | Report alias | Checked |
| `/reports/jahresreport` | Report | Checked |
| `/reports/jahresreport?darstellung=druckblatt` | Report view | Checked |
| `/reports/kategorien` | Report alias | Checked |
| `/reports/kontakte` | Report | Checked |
| `/reports/kosten` | Report alias | Checked |
| `/reports/kosten-gehalt` | Report | Checked |
| `/reports/liquiditaet` | Report alias | Checked |
| `/reports/onepager` | Report | Checked |
| `/reports/onepager?darstellung=druckblatt` | Report view | Checked |
| `/reports/onepager?darstellung=finanzcheck` | Report view | Checked |
| `/reports/pallocation` | Report | Checked |
| `/reports/pallocation?darstellung=einzahlungen` | Report view | Checked |
| `/reports/pallocation?darstellung=kennzahlen` | Report view | Checked |
| `/reports/pallocation?darstellung=klassen` | Report view | Checked |
| `/reports/pallocation?darstellung=rendite` | Report view | Checked |
| `/reports/pdepots` | Report | Checked |
| `/reports/peinzahlungen` | Report alias | Checked |
| `/reports/planungstreue` | Report alias | Checked |
| `/reports/prendite` | Report alias | Checked |
| `/reports/projekte` | Report alias | Checked |
| `/reports/psteuern` | Report | Checked |
| `/reports/psteuern?darstellung=bankkosten` | Report view | Checked |
| `/reports/psteuern?darstellung=ertraege` | Report view | Checked |
| `/reports/psteuern?darstellung=gesamt` | Report view | Checked |
| `/reports/psteuern?darstellung=kostenverlauf` | Report view | Checked |
| `/reports/sparquote` | Report | Checked |
| `/reports/sparziele` | Report alias | Checked |
| `/reports/vergleich` | Report alias | Checked |
| `/reports/vermoegen` | Report alias | Checked |
| `/reports/vermoegen-schulden` | Report | Checked |
| `/reports/vermoegen-schulden?darstellung=gesamt` | Report view | Checked |
| `/reports/vermoegen-schulden?darstellung=verlauf` | Report view | Checked |
| `/reports/vorschau` | Report alias | Checked |

## 5. Einstellungen

| Route | View | Status |
| --- | --- | --- |
| `/` | Offline startup | Checked |
| `/*` | Not found | Checked |
| `/dev/bauteile` | Dev/E2E only | Checked |
| `/dev/details` | Dev/E2E only | Checked |
| `/dev/diagramme` | Dev/E2E only | Checked |
| `/dev/panels` | Dev/E2E only | Checked |
| `/dev/report-answer` | Dev/E2E only | Checked |
| `/dev/start` | Dev/E2E only | Checked |
| `/einstellungen` | Phone index, desktop via ansicht=index | Checked |
| `/einstellungen/anlageklassen` | Page | Checked |
| `/einstellungen/datenquellen` | Page | Checked |
| `/einstellungen/depots` | Page | Checked |
| `/einstellungen/empfaenger` | Page | Checked |
| `/einstellungen/export` | Page | Checked |
| `/einstellungen/import` | Redirect | Checked |
| `/einstellungen/kontakte` | Page | Checked |
| `/einstellungen/konten` | Page | Checked |
| `/einstellungen/profil` | Page | Checked |
| `/einstellungen/projekte` | Page | Checked |
| `/einstellungen/sicherheit` | Page | Checked |
| `/einstellungen/warenkorb` | Page | Checked |
| `/konten/kontakte` | Contacts · loading | Checked |
| `/konten/kontakte` | Contacts · empty | Checked |
| `/konten/kontakte` | Contacts · error | Checked |
| `/konten/pruefen` | Document upload | Checked |
| `/login` | Page | Checked |
| `/plan/monat/einnahmen?monat=2026-09` | Payslip upload | Checked |
| `/reports/gehalt/historie` | Page | Checked |
| `/setup` | Page | Checked |

## 6. Forms

| Route | View | Status |
| --- | --- | --- |
| `/einstellungen/anlageklassen?panel=anlagegruppe` | Allocation dialog | Checked |
| `/einstellungen/anlageklassen?panel=anlageklasse` | Asset class dialog | Checked |
| `/einstellungen/anlageklassen?panel=instrument&instrument=sec-etfw` | Allocation dialog | Checked |
| `/einstellungen/anlageklassen?panel=sollquoten` | Allocation dialog | Checked |
| `/erfassen` | Page | Checked |
| `/konten/acc-giro?panel=buchung` | Capture dialog | Checked |
| `/konten/kontakte` | New contact dialog | Checked |
| `/vermoegen/portfolio/positionen?produkt=neu` | Product form | Checked |
| `/vermoegen/portfolio/sparplaene?sparplan=neu` | Savings plan dialog | Checked |
