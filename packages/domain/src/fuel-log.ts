import { z } from 'zod';
import { addDays } from './date/date';

export interface Refuel {
  date: string;
  amountCents: number;
  litres: string;
  odometer: string;
}
export interface FuelMatch {
  id: string;
  date: string;
  amountCents: number;
}
export interface FuelReview extends Refuel {
  verdict: 'booked' | 'ambiguous' | 'new';
  matches: FuelMatch[];
}

function invalid(): never {
  throw new Error('Invalid fuel log');
}

// Quoted notes can span lines and contain semicolons or doubled quotes.
function records(csv: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  for (let i = 0; i <= csv.length; i++) {
    const c = csv[i] ?? '\n';
    if (quoted) {
      if (c !== '"') field += c;
      else if (csv[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ';' || c === '\n' || c === '\r') {
      row.push(field.trim());
      field = '';
      closed = false;
      if (c !== ';') {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c === '"' && !field) {
      quoted = true;
    } else if (closed || c === '"') invalid();
    else field += c;
  }
  if (quoted || rows.length < 2) invalid();
  return rows;
}

function decimal(text: string, places: number) {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(text)) invalid();
  const [whole, fraction = ''] = text.replaceAll('.', '').split(',');
  if (fraction.length > places) invalid();
  const units = Number(whole + fraction.padEnd(places, '0'));
  if (!Number.isSafeInteger(units)) invalid();
  return {
    units,
    label: [String(Number(whole)), fraction.replace(/0+$/, '')].filter(Boolean).join(','),
  };
}

export function parseFuelLog(csv: string): Refuel[] {
  const [head, ...lines] = records(csv.replace(/^\uFEFF/, ''));
  const isoDay = z.iso.date();
  const headers = head!.map((h) =>
    h
      .toLowerCase()
      .replace(/\s*[[(].*$/, '')
      .replace(/[ _-]/g, ''),
  );
  function column(...names: string[]) {
    const indices = headers.flatMap((h, i) => (names.includes(h) ? [i] : []));
    if (indices.length !== 1) invalid();
    return indices[0]!;
  }
  const day = column('datum', 'tankdatum', 'date'),
    km = column('kilometerstand', 'kmstand', 'km', 'odometer', 'mileage'),
    quantity = column(
      'menge',
      'tankmenge',
      'kraftstoffmenge',
      'mengeinlitern',
      'quantityinlitres',
      'liter',
      'litres',
      'liters',
      'quantity',
      'volume',
      'getankt',
    ),
    total = column(
      'gesamtkosten',
      'gesamtpreis',
      'gesamtkostenineuro',
      'gesamt',
      'kosten',
      'betrag',
      'gesamtbetrag',
      'totalcost',
      'cost',
      'total',
      'totalprice',
    ),
    currency = column('währung', 'waehrung', 'currency');
  return lines.map((fields) => {
    if (fields.length !== headers.length || !['EUR', '€'].includes(fields[currency]!.toUpperCase()))
      invalid();
    const date = fields[day]!.replace(
      /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/,
      (_, d: string, m: string, y: string) => [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-'),
    );
    if (!isoDay.safeParse(date).success) invalid();
    const amount = decimal(fields[total]!, 2),
      litres = decimal(fields[quantity]!, 3);
    if (!amount.units || !litres.units) invalid();
    return {
      date,
      amountCents: -amount.units,
      litres: litres.label,
      odometer: decimal(fields[km]!, 3).label,
    };
  });
}

/** Input bookings are live and scoped to the chosen account. Compare exact cents without rounding a threshold. */
export function matchFuelLog(rows: Refuel[], bookings: FuelMatch[]): FuelReview[] {
  const days = new Map<string, FuelMatch[]>();
  for (const b of bookings) {
    const list = days.get(b.date) ?? [];
    list.push(b);
    days.set(b.date, list);
  }
  const used = new Set<string>();
  return rows.map((row) => {
    const matches = [row.date, addDays(row.date, -1), addDays(row.date, 1)]
      .flatMap((day) => days.get(day) ?? [])
      .filter(
        (b) =>
          !used.has(b.id) &&
          b.amountCents >= row.amountCents &&
          BigInt(b.amountCents) * 100n <= BigInt(row.amountCents) * 97n,
      );
    if (matches.length === 1) used.add(matches[0]!.id);
    return {
      ...row,
      matches,
      verdict: matches.length > 1 ? 'ambiguous' : matches.length ? 'booked' : 'new',
    };
  });
}

export interface FuelPreview {
  token: string;
  rows: (FuelReview & { removed: boolean })[];
}
