import { REDESIGN_ENABLED } from '../shell/redesign-flag';
import { findReport, REPORTS, type ReportEntry } from '../nav/reports-catalog';

/** Navigation only: report bodies and their financial queries remain independent. */
const LEGACY_HUB_GROUPS = [
  { id: 'income', name: 'Einnahmen/Ausgaben' },
  { id: 'wealth', name: 'Vermögen' },
  { id: 'portfolio', name: 'Portfolio' },
  { id: 'reports', name: 'Berichte' },
] as const;
export type HubGroup = 'income' | 'wealth' | 'portfolio' | 'reports' | 'analysis';
export const HUB_GROUPS = REDESIGN_ENABLED
  ? ([
      { id: 'reports', name: 'Berichte' },
      { id: 'analysis', name: 'Auswertungen' },
      { id: 'portfolio', name: 'Portfolio' },
      { id: 'income', name: 'Einnahmen und Ausgaben' },
    ] as const)
  : LEGACY_HUB_GROUPS;
export interface HubReport {
  id: string;
  no: number;
  group: HubGroup;
  name: string;
  question: string;
  sources: readonly string[];
}

/** Owner mapping in #487; content consolidation belongs to #621–623, not this catalog. */
const LEGACY_HUB_REPORTS: readonly HubReport[] = [
  {
    id: 'einnahmen-ausgaben',
    no: 1,
    group: 'income',
    name: 'Einnahmen und Cashflow',
    question: 'Woher kommt das Geld, und was bleibt nach den Ausgaben?',
    sources: ['einnahmen', 'einnahmen-ausgaben', 'cashflow', 'projekte'],
  },
  {
    id: 'ausgaben',
    no: 2,
    group: 'income',
    name: 'Ausgabenanalyse',
    question: 'Wofür und bei wem geben wir Geld aus?',
    sources: ['ausgaben', 'empfaenger'],
  },
  {
    id: 'gehalt',
    no: 3,
    group: 'income',
    name: 'Gehalt',
    question: 'Was bleibt vom Brutto, und wie hat es sich entwickelt?',
    sources: ['gehalt'],
  },
  {
    id: 'geldfluss',
    no: 4,
    group: 'income',
    name: 'Geldfluss',
    question: 'Wohin fließt das Geld?',
    sources: ['geldfluss'],
  },
  {
    id: 'sparquote',
    no: 5,
    group: 'income',
    name: 'Sparquote und Geldalter',
    question: 'Wie viel bleibt, und wie alt ist das ausgegebene Geld?',
    sources: ['sparquote'],
  },
  {
    id: 'budgettreue',
    no: 6,
    group: 'income',
    name: 'Budgettreue',
    question: 'Halten wir den Plan, stimmt 50/30/20?',
    sources: ['budgettreue'],
  },
  {
    id: 'abos',
    no: 7,
    group: 'income',
    name: 'Verträge und Kosten',
    question: 'Welche Verträge binden uns, und was kostet uns das Geld?',
    sources: ['abos', 'kosten'],
  },
  {
    id: 'inflation',
    no: 8,
    group: 'income',
    name: 'Persönliche Inflation',
    question: 'Wie stark steigen unsere Preise?',
    sources: ['inflation'],
  },
  {
    id: 'vermoegen-schulden',
    no: 9,
    group: 'wealth',
    name: 'Vermögen und Schulden',
    question: 'Was besitzen wir, was schulden wir, und wie entwickelt sich der Saldo?',
    sources: ['vermoegen', 'vermoegen-schulden', 'gesamtuebersicht'],
  },
  {
    id: 'pdepots',
    no: 10,
    group: 'portfolio',
    name: 'Depots im Vergleich',
    question: 'Wie schlägt sich jedes Depot?',
    sources: ['pdepots'],
  },
  {
    id: 'pallocation',
    no: 11,
    group: 'portfolio',
    name: 'Portfolio-Auswertung',
    question: 'Wie entwickeln sich Aufteilung, Einzahlungen, Wert und Rendite?',
    sources: ['pallocation', 'peinzahlungen', 'prendite'],
  },
  {
    id: 'psteuern',
    no: 12,
    group: 'portfolio',
    name: 'Kosten, Steuern, Erträge',
    question: 'Was bleibt nach Gebühren und Steuern?',
    sources: ['psteuern'],
  },
  {
    id: 'explorer',
    no: 13,
    group: 'reports',
    name: 'Auswertung',
    question: 'Wie verhalten sich Kategorien und Monate in einer eigenen Tabelle?',
    sources: ['explorer', 'kategorien', 'jahresansicht', 'gesamttabelle'],
  },
  {
    id: 'vergleich',
    no: 14,
    group: 'reports',
    name: 'Zeitraumvergleich',
    question: 'Was hat sich gegenüber damals geändert?',
    sources: ['vergleich'],
  },
  {
    id: 'onepager',
    no: 15,
    group: 'reports',
    name: 'Monatsbericht',
    question: 'Wie lief der Monat, auf einem Blatt?',
    sources: ['onepager'],
  },
  {
    id: 'jahresreport',
    no: 16,
    group: 'reports',
    name: 'Jahresbericht',
    question: 'Wie lief das Jahr?',
    sources: ['jahresreport'],
  },
  {
    id: 'kosten-gehalt',
    no: 17,
    group: 'income',
    name: 'Kosten im Verhältnis zum Gehalt',
    question: 'Wie viel vom Gehalt geht für diese Kosten auf, und wird es mehr oder weniger?',
    sources: ['kosten-gehalt'],
  },
];

/** Display numbers never become route or saved-view identities. Keep the old readers until cut-over. */
const redesignOrder = [
  'onepager',
  'jahresreport',
  'kontakte',
  'explorer',
  'vermoegen-schulden',
  'pdepots',
  'pallocation',
  'psteuern',
  'einnahmen-ausgaben',
  'ausgaben',
  'gehalt',
  'geldfluss',
  'sparquote',
  'budgettreue',
  'abos',
  'inflation',
  'kosten-gehalt',
] as const;
const REDESIGN_HUB_REPORTS: readonly HubReport[] = redesignOrder.map((id, index) => {
  const original = LEGACY_HUB_REPORTS.find((report) => report.id === id);
  const source = findReport(id)!;
  return {
    id,
    name:
      id === 'kontakte'
        ? 'Kontakte'
        : id === 'psteuern'
          ? 'Kosten und Steuern'
          : id === 'abos'
            ? 'Verträge und Abos'
            : id === 'vermoegen-schulden'
              ? 'Vermögensreport'
              : original!.name,
    question:
      id === 'abos'
        ? 'Welche Verträge binden uns, und was wurde teurer?'
        : id === 'psteuern'
          ? 'Was kostet uns das Geld, und was bleibt nach Steuern?'
          : (original?.question ?? source.question),
    group: index < 2 ? 'reports' : index < 4 ? 'analysis' : index < 8 ? 'portfolio' : 'income',
    no: index + 1,
    sources:
      id === 'onepager'
        ? ['onepager', 'finanzcheck']
        : id === 'ausgaben'
          ? ['ausgaben', 'empfaenger', 'vergleich', 'kategorien']
          : id === 'explorer'
            ? ['explorer', 'jahresansicht', 'gesamttabelle']
            : id === 'psteuern'
              ? ['psteuern', 'kosten']
              : id === 'abos'
                ? ['abos']
                : id === 'vermoegen-schulden'
                  ? ['vermoegen-schulden', 'vermoegen', 'gesamtuebersicht']
                  : (original?.sources ?? [id]),
  };
});
export const HUB_REPORTS = REDESIGN_ENABLED ? REDESIGN_HUB_REPORTS : LEGACY_HUB_REPORTS;

export const hubReport = (id: string) => HUB_REPORTS.find((report) => report.sources.includes(id));
export function reportAliases(report: HubReport) {
  return report.sources.flatMap((id) => {
    const source = findReport(id);
    return source && id !== 'gesamttabelle' && id !== report.id && source.name !== report.name
      ? [source]
      : [];
  });
}
export const matchingHubReports = (search: string, group?: HubGroup) => {
  const query = search.trim().toLocaleLowerCase('de-AT');
  return HUB_REPORTS.filter(
    (report) =>
      (!group || report.group === group) &&
      `${report.name} ${report.question} ${
        REDESIGN_ENABLED
          ? report.sources
              .map((id) => {
                const source = findReport(id);
                return `${id} ${source?.name ?? ''} ${source?.question ?? ''}`;
              })
              .join(' ')
          : ''
      }`
        .toLocaleLowerCase('de-AT')
        .includes(query),
  );
};
const RECENTS_KEY = 'budget.reports.recent.v1';

/** Store at most three public catalog IDs, never query parameters or report data. */
export function recentReports(): ReportEntry[] {
  try {
    const raw = sessionStorage.getItem(RECENTS_KEY);
    if (!raw || raw.length > 1024) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = [
      ...new Set(
        parsed.filter(
          (id): id is string =>
            typeof id === 'string' && REPORTS.some((report) => report.id === id),
        ),
      ),
    ].slice(0, 3);
    return ids.flatMap((id) => findReport(id) ?? []);
  } catch {
    return [];
  }
}
export function rememberReport(id: string) {
  const report = findReport(id);
  if (!report) return;
  try {
    sessionStorage.setItem(
      RECENTS_KEY,
      JSON.stringify(
        [
          report.id,
          ...recentReports()
            .filter((item) => item.id !== report.id)
            .map((item) => item.id),
        ].slice(0, 3),
      ),
    );
  } catch {
    /* Navigation also works when browser storage is unavailable. */
  }
}
