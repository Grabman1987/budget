import { expect, it } from 'vitest';
import { parseFuelLog, matchFuelLog } from './fuel-log';

const csv = `\uFEFFNotiz;Gesamtkosten;Datum;Kilometerstand;Kraftstoff;Währung;Menge (l)
"Probe; ""Nord""";100,00;29.02.2024;12.345;Diesel;EUR;50,25
;45,67;02.03.2024;12.800;Diesel;EUR;25,001
;1.234,56;08.03.2024;13.200;Diesel;EUR;600`;

it('reads German amounts and calendar days and applies the inclusive one-day and 3% boundaries', () => {
  const rows = parseFuelLog(csv);
  expect(rows).toEqual([
    { date: '2024-02-29', amountCents: -10000, litres: '50,25', odometer: '12345' },
    { date: '2024-03-02', amountCents: -4567, litres: '25,001', odometer: '12800' },
    { date: '2024-03-08', amountCents: -123456, litres: '600', odometer: '13200' },
  ]);
  const b = (id: string, date: string, amountCents: number) => ({ id, date, amountCents });
  const result = matchFuelLog(rows, [
    b('discount', '2024-03-01', -9700),
    b('too low', '2024-02-29', -9699),
    b('higher', '2024-02-29', -10001),
    b('exact', '2024-03-02', -4567),
    b('previous', '2024-03-01', -4500),
    b('late', '2024-03-10', -123456),
    b('refund', '2024-03-08', 123456),
  ]);
  expect(result.map((r) => [r.verdict, r.matches.map((m) => m.id)])).toEqual([
    ['booked', ['discount']],
    ['ambiguous', ['exact', 'previous']],
    ['new', []],
  ]);
});
it.each(['29.02.2023', '31.04.2024', '2024-13-01'])('rejects invalid day %s', (day) =>
  expect(() => parseFuelLog(csv.replace('29.02.2024', day))).toThrow(),
);
it.each(['1,234', '-1', '1.23', '0', ''])('rejects invalid total %s', (cost) =>
  expect(() => parseFuelLog(csv.replace('100,00', cost))).toThrow(),
);
it('never interprets another currency as EUR', () =>
  expect(() => parseFuelLog(csv.replace('EUR', 'USD'))).toThrow());

it('uses a matching booking only once across overlapping refuels', () => {
  const row = parseFuelLog(csv)[0]!;
  const booking = { id: 'one', date: row.date, amountCents: -9800 };
  expect(matchFuelLog([row, row], [booking])).toMatchObject([
    { verdict: 'booked', matches: [booking] },
    { verdict: 'new', matches: [] },
  ]);
});
