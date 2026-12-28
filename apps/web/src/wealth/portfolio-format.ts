import { privateAmount } from '@budget/ui';
import { formatScaled, MINUS } from '@budget/domain';
import { eur, longDay } from '../ledger/format';
import type { PositionQuote, PositionAccount } from '@budget/db';
export const basisReason = (accounts: readonly PositionAccount[]) =>
  accounts.some((account) => account.basisStatus === 'missing_fx')
    ? 'Wechselkurs für Einstand fehlt'
    : 'Einstand nicht vollständig dokumentiert';
/** Formatting at the edge only; all valuation, basis, gain and shares arrive from the server. */
export const unitsText = (value: number) => formatScaled(value, 8);
export const percentText = (bp: number | null, signed = false) =>
  bp === null
    ? '—'
    : `${bp < 0 ? MINUS : signed && bp > 0 ? '+' : ''}${new Intl.NumberFormat('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(bp) / 100)} %`;
export const moneyText = (value: number | null) => (value === null ? '—' : eur(value));
export const quoteText = (quote: PositionQuote | null) =>
  quote
    ? `${privateAmount(formatScaled(quote.priceMicro, 6, 2))} ${quote.currency === 'EUR' ? '€' : quote.currency}`
    : 'Kurs fehlt';
export const SOURCE_TEXT: Record<string, string> = {
  manual: 'manuell',
  import: 'übertragen',
  ariva: 'Kursabruf',
  coingecko: 'Kursabruf',
  cryptocalc: 'Ersatzquelle',
  yfinance: 'Ersatzquelle',
};
export const quoteStand = (quote: PositionQuote | null) =>
  quote
    ? `${longDay(quote.date)} · ${SOURCE_TEXT[quote.source] ?? 'gespeichert'}`
    : 'Kein gespeicherter Kurs';
