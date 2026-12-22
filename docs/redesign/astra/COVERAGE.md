# Astra route coverage

[Direction and comparisons](DIRECTION.md) · [Router](../../../apps/web/src/router.tsx) · [Page definitions](../../../apps/web/src/nav/pages.ts) · [Report IDs](../../../apps/web/src/reports/report-hub-model.ts)

The 54 rows in the [October inventory](../00-bestand.md) include two dynamic report patterns. The tables expand `/reports/$reportId` into the 17 current reports and `/reports/gruppe/$slug` into all five groups. They also include the later overview, contact and payee settings, bookmark redirects, the comparison alias, and six development routes. A dialog or alternate view with a query string is an additional check of its parent route.

**Checked** means a local synthetic Chromium capture at 1440 × 900 and 390 × 844 in light and dark, with the clock and server on 17 September 2026. Each viewport check records the destination, rendered page or dialog, document width, and uncaught errors. Dynamic paths use sample records, including a world fund, a savings plan, a checking account, a contact and a valuation warning. Redirects use the destination's layout. Inner scrolling in wide comparison tables is intentional. This is a presentation review. No financial operation was submitted.

## Switch isolation

For the first review I compared the seven original scenes at both widths and both themes, separately for builds with `VITE_BUDGET_REDESIGN=0` and `1`, with no Astra parameter or stored selection. Chromium used the seeded ledger, de-AT, fixed time 08:30 CEST, reduced motion and disabled screenshot animations. I waited for network idle and fonts, compared PNG bytes against the files from `fdec7633`, then decoded equal-sized images to RGB and counted all pixels with any channel difference, with zero tolerance.

- Original comparison against `3c2f46657` — 28/28 On and 27/28 Off identical. [Prüfen, Off, desktop light](screens/pruefen/off-1440-light.png) differed at ten pixels, x 276–277 and y 377–379, 418–420 and 491–493. They follow the rounded left borders of the segment control and its information control. Maximum absolute RGB differences were 1/2/1 out of 255. The geometry and text matched. The location and magnitude suggest rounding in edge antialiasing. A screenshot cannot establish the renderer's internal cause.
- Fresh builds after the review fixes — 28/28 On and 26/28 Off pixel-identical. The same ten pixels recurred in two captures of Prüfen. [Capture, Off, desktop dark](screens/erfassen/off-1440-dark.png) also had four pixels at the lower right curve of the note field (x 698–700, y 627–628), at most one level per channel. This is evidence for unchanged content and layout in those scenes, not universal pixel identity. No Linux baselines were written.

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
| `/reports` | Page | Open |
| `/reports/abos` | Report | Open |
| `/reports/ausgaben` | Report | Open |
| `/reports/budgettreue` | Report | Open |
| `/reports/cashflow` | Report alias | Open |
| `/reports/cashflow-verlauf` | Report alias | Open |
| `/reports/einnahmen` | Report alias | Open |
| `/reports/einnahmen-ausgaben` | Report | Open |
| `/reports/einnahmen-ausgaben/buchungen` | Page | Open |
| `/reports/empfaenger` | Report alias | Open |
| `/reports/explorer` | Report | Open |
| `/reports/finanzcheck` | Report alias | Open |
| `/reports/gehalt` | Report | Open |
| `/reports/geldfluss` | Report | Open |
| `/reports/gesamttabelle` | Report alias | Open |
| `/reports/gesamtuebersicht` | Report alias | Open |
| `/reports/gruppe/ausgaben` | Group | Open |
| `/reports/gruppe/monat` | Group | Open |
| `/reports/gruppe/portfolio` | Group | Open |
| `/reports/gruppe/ueberblick` | Group | Open |
| `/reports/gruppe/zukunft` | Group | Open |
| `/reports/inflation` | Report | Open |
| `/reports/jahresansicht` | Report alias | Open |
| `/reports/jahresreport` | Report | Open |
| `/reports/kategorien` | Report alias | Open |
| `/reports/kontakte` | Report | Open |
| `/reports/kosten` | Report alias | Open |
| `/reports/kosten-gehalt` | Report | Open |
| `/reports/liquiditaet` | Report alias | Open |
| `/reports/onepager` | Report | Open |
| `/reports/pallocation` | Report | Open |
| `/reports/pdepots` | Report | Open |
| `/reports/peinzahlungen` | Report alias | Open |
| `/reports/planungstreue` | Report alias | Open |
| `/reports/prendite` | Report alias | Open |
| `/reports/projekte` | Report alias | Open |
| `/reports/psteuern` | Report | Open |
| `/reports/sparquote` | Report | Open |
| `/reports/sparziele` | Report alias | Open |
| `/reports/vergleich` | Report alias | Open |
| `/reports/vermoegen` | Report alias | Open |
| `/reports/vermoegen-schulden` | Report | Open |
| `/reports/vorschau` | Report alias | Open |

## 5. Einstellungen

| Route | View | Status |
| --- | --- | --- |
| `/dev/bauteile` | Dev/E2E only | Open |
| `/dev/details` | Dev/E2E only | Open |
| `/dev/diagramme` | Dev/E2E only | Open |
| `/dev/panels` | Dev/E2E only | Open |
| `/dev/report-answer` | Dev/E2E only | Open |
| `/dev/start` | Dev/E2E only | Open |
| `/einstellungen` | Phone index, desktop via ansicht=index | Open |
| `/einstellungen/anlageklassen` | Page | Open |
| `/einstellungen/datenquellen` | Page | Open |
| `/einstellungen/depots` | Page | Open |
| `/einstellungen/empfaenger` | Page | Open |
| `/einstellungen/export` | Page | Open |
| `/einstellungen/import` | Redirect | Open |
| `/einstellungen/kontakte` | Page | Open |
| `/einstellungen/konten` | Page | Open |
| `/einstellungen/profil` | Page | Open |
| `/einstellungen/projekte` | Page | Open |
| `/einstellungen/sicherheit` | Page | Open |
| `/einstellungen/warenkorb` | Page | Open |
| `/login` | Page | Open |
| `/reports/gehalt/historie` | Page | Open |
| `/setup` | Page | Open |

## 6. Forms

| Route | View | Status |
| --- | --- | --- |
| `/einstellungen/anlageklassen?panel=anlageklasse` | Asset class dialog | Open |
| `/erfassen` | Page | Open |
| `/konten/acc-giro?panel=buchung` | Capture dialog | Open |
