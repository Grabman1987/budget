# Astra route coverage

[Direction and comparisons](DIRECTION.md) · [Router](../../../apps/web/src/router.tsx) · [Page definitions](../../../apps/web/src/nav/pages.ts) · [Report IDs](../../../apps/web/src/reports/report-hub-model.ts)

The 54 rows in the [October inventory](../00-bestand.md) include two dynamic report patterns. The tables expand `/reports/$reportId` into the 17 current reports and `/reports/gruppe/$slug` into all five groups. They also include the later overview, contact and payee settings, bookmark redirects, the comparison alias, and six development routes. A dialog or alternate view with a query string is an additional check of its parent route.

The list has 144 checks including alternate states, dialogs and redirects. A route can appear more than once.

**Checked** means a local synthetic Chromium capture at 1440 × 900 and 390 × 844 in light and dark, with the clock and server on 17 September 2026. Each viewport check records the destination, rendered page or dialog, document width, and uncaught errors. Dynamic paths use sample records, including a world fund, a savings plan, a checking account, a contact and a valuation warning. Redirects use the destination's layout. Inner scrolling in wide comparison tables is intentional. This is a presentation review. No financial operation was submitted.

Standalone checks use synthetic signed-out and first-run auth responses, an unknown URL and a simulated offline start. The contact list uses delayed, empty and failed local responses to exercise the shared states. Both upload dialogs stop before file selection. The development pages exercise shared tokens only. These checks cover representative states, not every possible data combination.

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
