# Astra · A working ledger

The first glance should tell me which amount matters and what I can do about it. On a wide screen, the balance shares a ruled sheet with its history so the register starts higher. On a phone, capture lives at the end of the navigation bar, leaving the right edge of every row for money.

## What prompted the change

I compared both builds at 1440 × 900 and 390 × 844 in light and dark with the same sample ledger. Off gives three figures similar weight on Heute, colours ordinary liabilities red and spends much of Konto on navigation and status. On makes the main figure clear, but 56 px totals, a full-width account graph and a separate legend strip push transactions down. Its blue grid competes with small labels in both themes. The phone repeats the report title, places capture over figures and gives each review source just 95 px for its text. A single Plan issue wraps across seven lines.

## Rules

- **Type.** Archivo with tabular figures. Main amounts use display 28/24 px (desktop/phone), page titles 20/18, section titles 16/17, body 15/16, tables 14/15 and supporting text 13. Barlow Semi Condensed at 12 marks technical labels and chart axes. Use 400–640 weights. Keep the 11 px phone tab labels.
- **Colour.** The generated `astra` roles follow the system or manual theme. Light/dark pairs are ground `#edf1f5/#101720`, sheet `#ffffff/#192432`, ink `#142131/#f1f5fb`, secondary ink `#364c62/#c0cede`, rule `#cbd6e0/#35485c`, selection and focus `#154db2/#91c2ff`, action red `#b02624/#ff998b`. Keep green for funded states, amber for due items and ink for signed balances. Preserve signs, labels, icons and chart line types.
- **Density.** Use 4/8/12/16 px steps, thin rules, 4 px corners and opaque writing surfaces. Keep the drafting grid in the gaps. Aim for one line per entry with 36 px mouse controls and 44 px touch targets. On narrow screens give secondary amounts a second line before shortening a number. Align totals to the right of their columns and retain de-AT signs, cents and currency.
- **Navigation.** Keep the five areas, resizable account tree, keyboard shortcuts, report aliases and source links. A filled selection marks the desktop location. The phone keeps the same order, a fixed capture target and the existing profile entry on Heute. No new navigation levels.
- **Trade-offs.** The chart gets less horizontal room on Konto. The phone gives up some tab width. Report questions remain searchable and available to assistive technology, but the index favours familiar names. Dots mark waiting work without counts. Existing interactive breakdowns, status explanations and actionable warnings stay available. The preview shares the current On component tree, with shared rules for headings, figures and working surfaces.

## Compare

Open `/?astra=1` in the local sample app. The tab remembers the choice through reloads. Open `/?astra=0` to restore the build default. The shared `data-budget-redesign="1"` marker supplies the primitives. Only `data-budget-astra="2"` enables the extra rules. Print keeps the existing styles.

Synthetic Chromium viewports, 17 September 2026. **Off** and **On** are the two original builds at `fdec7633`. **Astra** is the proposal. The last row uses the existing `/reports/vermoegen-schulden` route, titled “Vermögensreport” in On.

| Screen | Desktop light | Desktop dark | Phone light | Phone dark |
| --- | --- | --- | --- | --- |
| Shell + Heute | [Off](screens/heute/off-1440-light.png) · [On](screens/heute/on-1440-light.png) · [Astra](screens/heute/after-1440-light.png) | [Off](screens/heute/off-1440-dark.png) · [On](screens/heute/on-1440-dark.png) · [Astra](screens/heute/after-1440-dark.png) | [Off](screens/heute/off-390-light.png) · [On](screens/heute/on-390-light.png) · [Astra](screens/heute/after-390-light.png) | [Off](screens/heute/off-390-dark.png) · [On](screens/heute/on-390-dark.png) · [Astra](screens/heute/after-390-dark.png) |
| Konto | [Off](screens/konto/off-1440-light.png) · [On](screens/konto/on-1440-light.png) · [Astra](screens/konto/after-1440-light.png) | [Off](screens/konto/off-1440-dark.png) · [On](screens/konto/on-1440-dark.png) · [Astra](screens/konto/after-1440-dark.png) | [Off](screens/konto/off-390-light.png) · [On](screens/konto/on-390-light.png) · [Astra](screens/konto/after-390-light.png) | [Off](screens/konto/off-390-dark.png) · [On](screens/konto/on-390-dark.png) · [Astra](screens/konto/after-390-dark.png) |
| Buchung erfassen | [Off](screens/erfassen/off-1440-light.png) · [On](screens/erfassen/on-1440-light.png) · [Astra](screens/erfassen/after-1440-light.png) | [Off](screens/erfassen/off-1440-dark.png) · [On](screens/erfassen/on-1440-dark.png) · [Astra](screens/erfassen/after-1440-dark.png) | [Off](screens/erfassen/off-390-light.png) · [On](screens/erfassen/on-390-light.png) · [Astra](screens/erfassen/after-390-light.png) | [Off](screens/erfassen/off-390-dark.png) · [On](screens/erfassen/on-390-dark.png) · [Astra](screens/erfassen/after-390-dark.png) |
| Plan · Monat | [Off](screens/plan/off-1440-light.png) · [On](screens/plan/on-1440-light.png) · [Astra](screens/plan/after-1440-light.png) | [Off](screens/plan/off-1440-dark.png) · [On](screens/plan/on-1440-dark.png) · [Astra](screens/plan/after-1440-dark.png) | [Off](screens/plan/off-390-light.png) · [On](screens/plan/on-390-light.png) · [Astra](screens/plan/after-390-light.png) | [Off](screens/plan/off-390-dark.png) · [On](screens/plan/on-390-dark.png) · [Astra](screens/plan/after-390-dark.png) |
| Prüfen | [Off](screens/pruefen/off-1440-light.png) · [On](screens/pruefen/on-1440-light.png) · [Astra](screens/pruefen/after-1440-light.png) | [Off](screens/pruefen/off-1440-dark.png) · [On](screens/pruefen/on-1440-dark.png) · [Astra](screens/pruefen/after-1440-dark.png) | [Off](screens/pruefen/off-390-light.png) · [On](screens/pruefen/on-390-light.png) · [Astra](screens/pruefen/after-390-light.png) | [Off](screens/pruefen/off-390-dark.png) · [On](screens/pruefen/on-390-dark.png) · [Astra](screens/pruefen/after-390-dark.png) |
| Reports | [Off](screens/reports/off-1440-light.png) · [On](screens/reports/on-1440-light.png) · [Astra](screens/reports/after-1440-light.png) | [Off](screens/reports/off-1440-dark.png) · [On](screens/reports/on-1440-dark.png) · [Astra](screens/reports/after-1440-dark.png) | [Off](screens/reports/off-390-light.png) · [On](screens/reports/on-390-light.png) · [Astra](screens/reports/after-390-light.png) | [Off](screens/reports/off-390-dark.png) · [On](screens/reports/on-390-dark.png) · [Astra](screens/reports/after-390-dark.png) |
| Vermögen & Schulden | [Off](screens/bilanz/off-1440-light.png) · [On](screens/bilanz/on-1440-light.png) · [Astra](screens/bilanz/after-1440-light.png) | [Off](screens/bilanz/off-1440-dark.png) · [On](screens/bilanz/on-1440-dark.png) · [Astra](screens/bilanz/after-1440-dark.png) | [Off](screens/bilanz/off-390-light.png) · [On](screens/bilanz/on-390-light.png) · [Astra](screens/bilanz/after-390-light.png) | [Off](screens/bilanz/off-390-dark.png) · [On](screens/bilanz/on-390-dark.png) · [Astra](screens/bilanz/after-390-dark.png) |

## Extension

[Route coverage and switch verification](COVERAGE.md). Each pair compares the existing On build with Astra on the same synthetic screen.

| Screen | Desktop light | Desktop dark | Phone light | Phone dark |
| --- | --- | --- | --- | --- |
| Vermögen | [On](screens/wealth/on-1440-light.png) · [Astra](screens/wealth/after-1440-light.png) | [On](screens/wealth/on-1440-dark.png) · [Astra](screens/wealth/after-1440-dark.png) | [On](screens/wealth/on-390-light.png) · [Astra](screens/wealth/after-390-light.png) | [On](screens/wealth/on-390-dark.png) · [Astra](screens/wealth/after-390-dark.png) |
