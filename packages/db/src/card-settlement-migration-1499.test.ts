import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsFolder, migrateDatabase, openDatabase } from './client';

const TAG = '0065_card_settlement_amount';

it('0065 defaults every payment to its fixed amount and rolls back guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-card-settlement-'));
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
    const before = rows() as Record<string, unknown>[];
    migrateDatabase(opened.db);
    migrateDatabase(opened.db);
    const migrated = before.map((r) => ({ ...r, amount_source: 'fixed' }));
    expect(rows()).toEqual(migrated);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(() => opened.sqlite.exec("UPDATE expected_payment SET amount_source = 'x'")).toThrow(
      /CHECK/,
    );
    for (const later of journal.entries.filter((e) => e.idx > added.idx).reverse())
      opened.sqlite.transaction(() =>
        opened.sqlite.exec(readFileSync(join(folder, 'rollback', `${later.tag}.sql`), 'utf8')),
      )();
    const rollback = readFileSync(join(folder, 'rollback', `${TAG}.sql`), 'utf8');
    const roll = () => opened.sqlite.transaction(() => opened.sqlite.exec(rollback))();
    opened.sqlite.exec("UPDATE expected_payment SET amount_source = 'statement' WHERE id = 'q'");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec("UPDATE expected_payment SET amount_source = 'fixed'");
    roll();
    expect(rows()).toEqual(before);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(migrated);
  } finally {
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
