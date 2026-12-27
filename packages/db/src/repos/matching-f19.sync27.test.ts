import { matchBankLines } from '@budget/domain';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type OpenedDatabase } from '../client';
import { expectedOccurrence, inboxItem, payee } from '../schema';
import { learnBankPayee, suggestedBankPayee } from './assignment-rules';
import { unlinkedBankTargets } from './bank-followups';
import { createBooking, createTransfer } from './bookings';
import { accounts, createEntity } from './entities';
import { createExpectedPayment, matchOccurrences } from './expected';
import { seedBasics, testCtx as ctx } from './test-helpers';

const TODAY = '2026-03-12';
let opened: OpenedDatabase;
let db: OpenedDatabase['db'];
beforeEach(() => {
  opened = createTestDatabase();
  db = opened.db;
  seedBasics(db);
  accounts.create(
    db,
    {
      id: 'depotcash',
      name: 'Plattform',
      type: 'checking',
      role: 'investment',
      onBudget: false,
      openingDate: '2023-10-01',
    },
    ctx,
  );
});
afterEach(() => opened.close());

const plan = (over: Record<string, unknown>) =>
  createExpectedPayment(
    db,
    { name: 'Plan', accountId: 'giro', dueDay: 10, startDate: '2026-03-01', ...over } as never,
    { validFrom: '2026-01-01', amountCents: 2_100 },
    ctx,
    TODAY,
  ).payment;
const outcome = (paymentId: string) => {
  const occ = db
    .select()
    .from(expectedOccurrence)
    .where(eq(expectedOccurrence.expectedPaymentId, paymentId))
    .all()
    .find((o) => o.dueDate === '2026-03-10')!;
  const proposals = db
    .select()
    .from(inboxItem)
    .all()
    .filter((i) => i.refId === occ.id && i.resolvedAt === null);
  return { linked: occ.bookingId !== null, proposed: proposals.length > 0 };
};

describe('F19 matching of planned payments', () => {
  it('proposes the exact amount one day later when the bank text has no known payee', () => {
    const p = plan({ payeeId: 'p1', categoryId: 'miete' });
    createBooking(
      db,
      {
        accountId: 'giro',
        date: '2026-03-11',
        amountCents: -2_100,
        source: 'bank',
        memo: 'IE 21,00 E-COMM 11.03.26 01:54 D2, MUSTER* CLOUD SUB DUBLIN',
        bankRawText: 'IE 21,00 E-COMM 11.03.26 01:54 D2, MUSTER* CLOUD SUB DUBLIN',
        splits: [{ amountCents: -2_100, categoryId: null }],
      },
      ctx,
    );
    matchOccurrences(db, TODAY);
    expect(outcome(p.id)).toMatchObject({ proposed: true });
  });

  it('finds the transfer behind a plan that names only a category (savings plan)', () => {
    const p = plan({ categoryId: 'reise' });
    createTransfer(
      db,
      { date: '2026-03-10', fromAccountId: 'giro', toAccountId: 'depotcash', amountCents: 2_100 },
      ctx,
    );
    matchOccurrences(db, TODAY);
    const { linked, proposed } = outcome(p.id);
    expect(linked || proposed).toBe(true);
  });

  it('links a plain planned transfer as soon as the matcher runs (passes: only the trigger lacks)', () => {
    const p = plan({ targetAccountId: 'spar' });
    createTransfer(
      db,
      { date: '2026-03-10', fromAccountId: 'giro', toAccountId: 'spar', amountCents: 2_100 },
      ctx,
    );
    expect(outcome(p.id).linked).toBe(false);
    matchOccurrences(db, TODAY);
    expect(outcome(p.id).linked).toBe(true);
  });

  it('does not link a planned transfer to a transfer into another account', () => {
    const p = plan({ targetAccountId: 'spar' });
    createTransfer(
      db,
      {
        date: '2026-03-10',
        fromAccountId: 'giro',
        toAccountId: 'depotcash',
        amountCents: 2_100,
      },
      ctx,
    );
    matchOccurrences(db, TODAY);
    expect(outcome(p.id).linked).toBe(false);
  });
});

describe('F19 bank text and import', () => {
  const learned = 'US 216,00 E-COMM 21.10.26 02:53 D2, MUSTER* CLOUD SUB 94104 SAN FRANCISCO';
  const suggest = (text: string) => {
    createEntity(db, payee, { id: 'cloud', name: 'Ganz anderer Name' }, ctx);
    learnBankPayee(db, 'src', learned, 'cloud', ctx);
    return suggestedBankPayee(db, 'src', null, text).payeeId;
  };
  it('knows a learned card merchant on another day with another amount', () => {
    expect(
      suggest('US 21,60 E-COMM 21.11.26 01:54 D2, MUSTER* CLOUD SUB 94104 SAN FRANCISCO'),
    ).toBe('cloud');
  });
  it('knows a learned card merchant that now bills from another city', () => {
    expect(suggest('IE 21,60 E-COMM 21.12.26 01:54 D2, MUSTER* CLOUD SUB D04 DUBLIN 4,')).toBe(
      'cloud',
    );
  });

  it('the next import links hand-entered bookings dated one day before the value date (passes)', () => {
    for (const amountCents of [-250_000, -3_499, -1_360])
      createBooking(
        db,
        {
          accountId: 'giro',
          date: '2026-03-10',
          amountCents,
          status: 'pending',
          splits: [{ amountCents, categoryId: 'essen' }],
        },
        ctx,
      );
    const lines = [-250_000, -3_499, -1_360].map((amountCents, i) => ({
      key: `l${i}`,
      accountId: 'giro',
      date: '2026-03-11',
      amountCents,
      currency: 'EUR',
    }));
    const found = matchBankLines(
      lines,
      unlinkedBankTargets(db, 'giro', '2026-03-07', '2026-03-15'),
    );
    expect([...found.values()].map((m) => m.kind)).toEqual(['linked', 'linked', 'linked']);
  });
});
