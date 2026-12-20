import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsFolder, migrateDatabase, openDatabase } from './client';

const TAG = '0062_planned_transfer_target';

it('0062 adds an empty target account without touching payments and rolls back guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-transfer-target-'));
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
    // Exercise rollback at 0062, before the guard against later migrations applies.
    copyFileSync(join(folder, TAG + '.sql'), join(old, TAG + '.sql'));
    writeFileSync(
      join(old, 'meta/_journal.json'),
      JSON.stringify({ ...previous, entries: [...previous.entries, added] }),
    );
    opened.sqlite.exec(`
      INSERT INTO account (id,name,type,role,on_budget,opening_date) VALUES ('a','Konto Muster','checking','budget',1,'2026-01-01');
      INSERT INTO expected_payment (id,name,account_id,due_day) VALUES ('p','Zahlung Muster','a',5),('q','Ohne Konto',NULL,7);
      INSERT INTO expected_payment_version (id,expected_payment_id,valid_from,amount_cents) VALUES ('v','p','2026-01-01',1234);
    `);
    const rows = () => opened.sqlite.prepare('SELECT * FROM expected_payment ORDER BY id').all();
    const versions = () => opened.sqlite.prepare('SELECT * FROM expected_payment_version').all();
    const before = rows() as Record<string, unknown>[];
    const beforeVersions = versions();
    migrateDatabase(opened.db, old);
    migrateDatabase(opened.db, old);
    expect(rows()).toEqual(before.map((r) => ({ ...r, target_account_id: null })));
    expect(versions()).toEqual(beforeVersions);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(() =>
      opened.sqlite.exec("UPDATE expected_payment SET target_account_id = 'missing'"),
    ).toThrow(/FOREIGN KEY/);

    const rollback = readFileSync(join(folder, 'rollback', `${TAG}.sql`), 'utf8');
    const roll = () => opened.sqlite.transaction(() => opened.sqlite.exec(rollback))();
    opened.sqlite.exec("UPDATE expected_payment SET target_account_id = 'a' WHERE id = 'q'");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec('UPDATE expected_payment SET target_account_id = NULL');
    roll();
    expect(rows()).toEqual(before);
    expect(versions()).toEqual(beforeVersions);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    migrateDatabase(opened.db, old);
    expect(rows()).toEqual(before.map((r) => ({ ...r, target_account_id: null })));
  } finally {
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
