import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BALANCE_CHANGE_MARKER,
  balanceFingerprint,
  BalanceGuardError,
  withUnchangedBalances,
} from './balance-guard';
import {
  createTestDatabase,
  defaultMigrationsFolder,
  migrateDatabase,
  openDatabase,
  type OpenedDatabase,
} from './client';

let root: string;
let opened: OpenedDatabase;
type Journal = { entries: { idx: number; tag: string; when: number }[] };

/** The real migrations plus synthetic ones on top. */
function folderWith(...migrations: string[]): string {
  const folder = mkdtempSync(join(root, 'migrations-'));
  mkdirSync(join(folder, 'meta'));
  const real = defaultMigrationsFolder();
  const journal = JSON.parse(readFileSync(join(real, 'meta/_journal.json'), 'utf8')) as Journal;
  for (const e of journal.entries)
    copyFileSync(join(real, `${e.tag}.sql`), join(folder, `${e.tag}.sql`));
  const last = journal.entries.at(-1)!;
  migrations.forEach((text, i) => {
    const tag = `9${i}_synthetic`;
    journal.entries.push({ ...last, idx: last.idx + 1 + i, tag, when: last.when + 1 + i });
    writeFileSync(join(folder, `${tag}.sql`), text);
  });
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  return folder;
}
const image = () => opened.sqlite.serialize().toString('base64');
const failure = (run: () => unknown): Error => {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a failure');
};
const migrationCount = () =>
  opened.sqlite.prepare('SELECT COUNT(*) FROM __drizzle_migrations').pluck().get();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'budget-guard-'));
  opened = createTestDatabase();
  opened.sqlite.exec(`
    INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents,deleted_at) VALUES
      ('a','Konto Muster','checking','budget',1,'2026-01-01',10000,NULL),
      ('gone','Altes Muster','checking','budget',1,'2026-01-01',300,'2026-05-01T00:00:00.000Z');
    INSERT INTO booking (id,account_id,date,amount_cents,status,deleted_at) VALUES
      ('early','a','2025-12-31',-777,'confirmed',NULL),
      ('jan','a','2026-01-15',-100,'confirmed',NULL),
      ('feb','a','2026-02-15',-250,'pending',NULL),
      ('deleted','a','2026-02-16',-999,'confirmed','2026-03-01T00:00:00.000Z'),
      ('old','gone','2026-01-20',-50,'reconciled',NULL);
  `);
});
afterEach(() => {
  opened.close();
  rmSync(root, { recursive: true, force: true });
});

it('fingerprints every account and month from the opening date on, all and cleared', () => {
  const print = Object.fromEntries(
    [...balanceFingerprint(opened.db)!].map(([id, facts]) => [id, Object.fromEntries(facts)]),
  );
  expect(print).toEqual({
    a: {
      'opening balance': '10000',
      'opening date': '2026-01-01',
      deleted: '0',
      '2026-01': '-100|-100',
      '2026-02': '-250|0',
    },
    gone: {
      'opening balance': '300',
      'opening date': '2026-01-01',
      deleted: '1',
      '2026-01': '-50|-50',
    },
  });
});

it.each([
  ['one amount', "UPDATE booking SET amount_cents = -101 WHERE id = 'jan'", 'a', 1],
  ['money between months', "UPDATE booking SET date = '2026-02-15' WHERE id = 'jan'", 'a', 2],
  ['a status', "UPDATE booking SET status = 'confirmed' WHERE id = 'feb'", 'a', 1],
  ['the opening balance', "UPDATE account SET opening_balance_cents = 9999 WHERE id = 'a'", 'a', 1],
  // The early booking counts from now on: the date itself and December.
  ['the opening date', "UPDATE account SET opening_date = '2025-12-01' WHERE id = 'a'", 'a', 2],
  ['a deleted account', "UPDATE booking SET amount_cents = -51 WHERE id = 'old'", 'gone', 1],
  ['a removed account', "DELETE FROM account WHERE id = 'gone'", 'gone', 1],
])('a migration that changes %s rolls back completely', (_name, change, account, deviations) => {
  const folder = folderWith(
    `CREATE TABLE synthetic (id text);--> statement-breakpoint\n${change.startsWith('DELETE') ? "DELETE FROM booking WHERE account_id = 'gone';--> statement-breakpoint\n" : ''}${change};`,
  );
  const before = image();
  const error = failure(() => migrateDatabase(opened.db, folder));
  expect(error).toBeInstanceOf(BalanceGuardError);
  expect(error.message).toBe(
    `BALANCE_GUARD: ${deviations} deviation(s), everything rolled back; accounts: ${account}`,
  );
  // Schema, data and migrations table are byte for byte the old ones, and the old version starts.
  expect(image()).toBe(before);
  migrateDatabase(opened.db);
  expect(opened.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
  opened.sqlite.exec("UPDATE booking SET memo = 'Muster' WHERE id = 'jan'");
});

it('lets a declared migration pass, but not an undeclared one before or after it', () => {
  const change = "UPDATE booking SET amount_cents = amount_cents - 1 WHERE id = 'jan';";
  const declared = `${BALANCE_CHANGE_MARKER}\n${change}`;
  for (const folder of [folderWith(declared, change), folderWith(change, declared)])
    expect(failure(() => migrateDatabase(opened.db, folder)).message).toContain(
      'BALANCE_GUARD: 1 ',
    );
  const count = migrationCount();
  migrateDatabase(opened.db, folderWith(declared));
  expect(migrationCount()).toBe(Number(count) + 1);
  expect(
    opened.sqlite.prepare("SELECT amount_cents FROM booking WHERE id = 'jan'").pluck().get(),
  ).toBe(-101);
});

it('passes a harmless schema change with a new empty account and does nothing on the next start', () => {
  const folder = folderWith(
    `ALTER TABLE booking ADD synthetic text;--> statement-breakpoint
INSERT INTO account (id,name,type,role,on_budget,opening_date) VALUES ('new','Neu Muster','checking','budget',1,'2026-01-01');`,
  );
  migrateDatabase(opened.db, folder);
  const before = image();
  const all = vi.spyOn(opened.db, 'all');
  migrateDatabase(opened.db, folder);
  expect(all).toHaveBeenCalledTimes(1); // only the foreign key check, no fingerprint
  expect(image()).toBe(before);
});

it('refuses a new account that brings money', () => {
  const folder = folderWith(
    "INSERT INTO account (id,name,type,role,on_budget,opening_date,opening_balance_cents) VALUES ('new','Neu Muster','checking','budget',1,'2026-01-01',5);",
  );
  expect(failure(() => migrateDatabase(opened.db, folder)).message).toContain('accounts: new');
});

it('rolls a foreign key violation back before the commit', () => {
  const before = image();
  const folder = folderWith(
    "INSERT INTO booking_split (id,booking_id,amount_cents) VALUES ('s','missing',0);",
  );
  expect(failure(() => migrateDatabase(opened.db, folder)).message).toContain(
    'foreign key violation',
  );
  expect(image()).toBe(before);
});

it('skips a fresh database and one without the needed columns', () => {
  const fresh = openDatabase(':memory:');
  try {
    expect(balanceFingerprint(fresh.db)).toBeNull();
    migrateDatabase(fresh.db);
    expect(balanceFingerprint(fresh.db)!.size).toBe(0);
  } finally {
    fresh.close();
  }
});

it('runs an operator change under the guard and aborts it on a deviation', () => {
  expect(
    withUnchangedBalances(opened.db, () => {
      opened.sqlite.exec("UPDATE account SET name = 'Neuer Name' WHERE id = 'a'");
      return 'done';
    }),
  ).toBe('done');
  const before = image();
  expect(() =>
    withUnchangedBalances(opened.db, () =>
      opened.sqlite.exec("UPDATE booking SET amount_cents = -1 WHERE id = 'jan'"),
    ),
  ).toThrow(BalanceGuardError);
  expect(image()).toBe(before);
});
