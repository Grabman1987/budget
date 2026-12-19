import type { NormalMonthReportData } from '@budget/db';
import { eur } from '../ledger/format';

/** A result in words: "200,00 € Minus", "100,00 € Plus" or "ausgeglichen". */
export const resultText = (cents: number): string =>
  cents === 0 ? 'ausgeglichen' : `${eur(Math.abs(cents))} ${cents < 0 ? 'Minus' : 'Plus'}`;

const percent = (bp: number): string =>
  `${new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 }).format(bp / 100)} %`;
export const shareOfSpecial = (bp: number | null): string => (bp === null ? '–' : percent(bp));

const monthsText = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** Why the page shows no yearly balance. */
export function balanceGapText(data: NormalMonthReportData): string {
  if (data.balanceMissing === 'incomplete')
    return `Eine Jahresbilanz braucht zwölf abgeschlossene Monate; bisher ${
      data.months.length === 1 ? 'ist es einer' : `sind es ${data.months.length}`
    }.`;
  if (data.balanceMissing === 'inseparable') {
    const n = data.months.filter((m) => m.inseparable).length;
    return `Eine Jahresbilanz gibt es nicht: In ${monthsText(n, 'einem Monat', 'Monaten')} steht laut Gehaltszettel eine Sonderzahlung im Gehalt, die nicht getrennt gebucht ist. Sie wird nicht geschätzt.`;
  }
  if (data.balanceMissing === 'missing')
    return `Eine Jahresbilanz gibt es nicht: In ${monthsText(data.missingMonths, 'einem Monat', 'Monaten')} ist kein Gehalt gebucht.`;
  return '';
}

/** The answer in one sentence (or two), computed from the data. */
export function normalMonthStatement(data: NormalMonthReportData): string {
  const { average, balance } = data;
  if (data.months.length === 0) return 'Es gibt noch keinen abgeschlossenen Monat.';
  if (average.salaryCents === null || average.withoutPeriodicCents === null)
    return 'In den abgeschlossenen Monaten ist kein laufendes Gehalt gebucht.';
  if (average.withPeriodicCents === null)
    return `Ohne periodische Kosten endet ein normaler Monat im Schnitt mit ${resultText(average.withoutPeriodicCents)}. Für das Zwölftel der periodischen Kosten braucht es zwölf abgeschlossene Monate.`;
  const first = `Ein normaler Monat endet im Schnitt mit ${resultText(average.withPeriodicCents)}.`;
  if (!balance) return `${first} ${balanceGapText(data)}`;
  // Worded from the figure the sentence names, so a rounding cent never contradicts it.
  if (average.withPeriodicCents >= 0)
    return balance.specialCents > 0
      ? `${first} Das laufende Gehalt deckt auch die periodischen Kosten; die Sonderzahlungen von ${eur(balance.specialCents)} bleiben ganz übrig.`
      : `${first} Das laufende Gehalt deckt auch die periodischen Kosten.`;
  if (balance.specialCents <= 0)
    return `${first} Über zwölf Monate fehlen ${eur(balance.gapCents)}; Sonderzahlungen sind keine gebucht.`;
  if (balance.gapCents === 0) return first;
  return balance.remainingCents >= 0
    ? `${first} Sonderzahlungen gleichen das aus, davon bleiben ${shareOfSpecial(balance.remainingBp)} übrig.`
    : `${first} Die Sonderzahlungen von ${eur(balance.specialCents)} gleichen das nicht ganz aus, es fehlen ${eur(-balance.remainingCents)}.`;
}

export const nameOf = (data: NormalMonthReportData, key: string): string =>
  data.names.find((n) => n.key === key)?.name ?? key;
