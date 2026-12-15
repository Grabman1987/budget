import { formatPercent, type CostSalaryStatement, type CostSalaryYear } from '@budget/domain';
import { privateAmount } from '@budget/ui';
import { monthLong, monthShort } from './spending-shared';

/** Selection and wording of "Kosten im Verhältnis zum Gehalt". Figures come from the domain. */

const KEY = 'budget.reports.cost-salary.categories';
const MAX = 50;

/** `?kategorien=`: the validated ids in the URL; `undefined` when the link carries none. */
export function selectionFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.filter((id): id is string => typeof id === 'string'))]
    .filter((id) => id && id.length <= 64 && !id.includes(','))
    .slice(0, MAX);
}

export function rememberedSelection(): string[] {
  try {
    return selectionFrom(localStorage.getItem(KEY)?.split(',')) ?? [];
  } catch {
    return [];
  }
}

export function rememberSelection(ids: readonly string[]): void {
  try {
    if (ids.length) localStorage.setItem(KEY, ids.join(','));
    else localStorage.removeItem(KEY);
  } catch {
    // The report works without device storage; the URL keeps the selection.
  }
}

/** A share with one decimal, masked like an amount; `–` without a salary. */
export const shareText = (bp: number | null) =>
  bp === null ? '–' : privateAmount(formatPercent(bp));

/** Change in percentage points: a minus only when negative, no plus prefix (#1161). */
export const pointsText = (bp: number | undefined) =>
  bp === undefined ? '–' : privateAmount(formatPercent(bp).replace('%', 'Pp.'));

/** What a partial year covers (`ab Juni`, `bis heute`, `bis Mai`); empty for a complete one. */
export function coverageText(
  year: Pick<CostSalaryYear, 'complete' | 'running' | 'firstMonth' | 'lastMonth' | 'months'>,
): string {
  if (year.complete) return '';
  const name = (month: string) => monthLong(month).split(' ')[0]!;
  const parts = [
    ...(year.firstMonth.endsWith('-01') ? [] : [`ab ${name(year.firstMonth)}`]),
    ...(year.running
      ? ['bis heute']
      : year.lastMonth.endsWith('-12')
        ? []
        : [`bis ${name(year.lastMonth)}`]),
  ];
  return parts.join(' ') || `${year.months} Monate`;
}

/** The answer in one sentence: first against last complete year, otherwise the current share. */
export function statementText(
  statement: CostSalaryStatement | null,
  shared: boolean,
  years: readonly CostSalaryYear[],
): string {
  if (!statement) return 'Im Zeitraum ist kein Gehalt gebucht, deshalb gibt es keinen Anteil.';
  const share = (p: { totalBp: number; ownBp: number }) => (shared ? p.ownBp : p.totalBp);
  const subject = shared ? 'Dein Anteil an den Kosten' : 'Der Anteil der Kosten';
  if (statement.kind === 'current') {
    const year = years.find((y) => y.year === statement.at.year);
    const cover = year ? coverageText(year) : '';
    return `${subject} liegt ${statement.at.year}${cover ? ` (${cover})` : ''} bei ${shareText(
      share(statement.at),
    )} des Nettogehalts.`;
  }
  const from = share(statement.from);
  const to = share(statement.to);
  if (from === to)
    return `${subject} blieb von ${statement.from.year} bis ${statement.to.year} bei ${shareText(to)} des Nettogehalts.`;
  return `${subject} ${to < from ? 'sank' : 'stieg'} von ${shareText(from)} (${statement.from.year}) auf ${shareText(to)} (${statement.to.year}) des Nettogehalts.`;
}

/** Names the gaps: all of them up to four, then the first three and the number of the others. */
export function gapText(gaps: readonly string[]): string {
  const names = gaps.slice(0, gaps.length > 4 ? 3 : 4).map(monthShort);
  const more = gaps.length - names.length;
  return `Ohne gebuchtes Gehalt und deshalb nicht gerechnet: ${names.join(', ')}${
    more > 0 ? ` und ${more} weitere` : ''
  }.`;
}
