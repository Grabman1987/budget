import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsFolder, migrateDatabase, openDatabase } from './client';

const TAG = '0063_expected_interval_months';

it('0063 adds a nullable monthly interval without touching payments and rolls back guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-interval-months-'));
  const folder = defaultMigrationsFolder();
  const old = join(root, 'old');
  mkdirSync(join(old, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  const added = journal.entries.find((e) => e.tag === TAG)!;
  const previous = { ...journal, entries: journal.entries.filter((e) => e.idx < added.idx) };
  writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(previous));
  for (const e of previous.entries)
    copyFileSync(join(folder, e.tag + '.sql'), join(old, e.tag + '.sql'));
  const opened = openDatabase(':memory:');
  try {
    migrateDatabase(opened.db, old);
    opened.sqlite.exec(`
      INSERT INTO account (id,name,type,role,on_budget,opening_date) VALUES ('a','Konto Muster','checking','budget',1,'2026-01-01');
      INSERT INTO expected_payment (id,name,account_id,due_day) VALUES ('p','Zahlung Muster','a',5),('q','Ohne Konto',NULL,7);
      INSERT INTO expected_payment_version (id,expected_payment_id,valid_from,amount_cents) VALUES ('v','p','2026-01-01',1234);
    `);
    const rows = () => opened.sqlite.prepare('SELECT * FROM expected_payment ORDER BY id').all();
    // Columns of later migrations, with their defaults.
    const later = { amount_source: 'fixed' };
    const versions = () => opened.sqlite.prepare('SELECT * FROM expected_payment_version').all();
    const before = rows() as Record<string, unknown>[];
    const beforeVersions = versions();
    migrateDatabase(opened.db);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(before.map((r) => ({ ...r, interval_months: null, ...later })));
    expect(versions()).toEqual(beforeVersions);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(() => opened.sqlite.exec('UPDATE expected_payment SET interval_months = 1')).toThrow(
      /CHECK/,
    );

    expect(() => opened.sqlite.exec('UPDATE expected_payment SET interval_months = 2.5')).toThrow(
      /CHECK/,
    );
    expect(() => opened.sqlite.exec('UPDATE expected_payment SET interval_months = 12')).toThrow(
      /CHECK/,
    );
    expect(() =>
      opened.sqlite.exec("UPDATE expected_payment SET rhythm='weekly', interval_months = 2"),
    ).toThrow(/CHECK/);
    // Roll back newer migrations first, as required by the 0063 guard.
    for (const newer of journal.entries.filter((e) => e.idx > added.idx).reverse())
      opened.sqlite.transaction(() =>
        opened.sqlite.exec(readFileSync(join(folder, 'rollback', `${newer.tag}.sql`), 'utf8')),
      )();
    const rollback = readFileSync(join(folder, 'rollback', `${TAG}.sql`), 'utf8');
    const roll = () => opened.sqlite.transaction(() => opened.sqlite.exec(rollback))();
    opened.sqlite.exec("UPDATE expected_payment SET interval_months = 2 WHERE id = 'q'");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec('UPDATE expected_payment SET interval_months = NULL');
    roll();
    expect(rows()).toEqual(before);
    expect(versions()).toEqual(beforeVersions);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(before.map((r) => ({ ...r, interval_months: null, ...later })));
  } finally {
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
