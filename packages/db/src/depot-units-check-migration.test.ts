import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsFolder, migrateDatabase, openDatabase } from './client';

const TAG = '0066_depot_units_check';

it('0066 keeps every stored check as a cash check, runs twice and rolls back guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-depot-units-'));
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
      INSERT INTO account (id,name,type,role,on_budget,opening_date) VALUES
        ('a','Konto Muster','checking','budget',1,'2026-01-01'),
        ('d','Depot Muster','brokerage','investment',0,'2026-01-01');
      INSERT INTO account_reconciliation (id,account_id,date,statement_balance_cents,cleared_balance_cents) VALUES
        ('r1','a','2026-02-01',1234,1234),('r2','d','2026-02-01',0,0);
      INSERT INTO security (id,name,kind) VALUES ('s','Wert Muster','etf');
    `);
    const rows = () =>
      opened.sqlite.prepare('SELECT * FROM account_reconciliation ORDER BY id').all();
    const before = rows() as Record<string, unknown>[];
    migrateDatabase(opened.db);
    migrateDatabase(opened.db);
    const migrated = before.map((r) => ({ ...r, kind: 'cash' }));
    expect(rows()).toEqual(migrated);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(() => opened.sqlite.exec("UPDATE account_reconciliation SET kind = 'x'")).toThrow(
      /CHECK/,
    );
    expect(
      opened.sqlite
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'account_reconciliation_unit'",
        )
        .get(),
    ).toEqual({ n: 3 });
    for (const later of journal.entries.filter((e) => e.idx > added.idx).reverse())
      opened.sqlite.transaction(() =>
        opened.sqlite.exec(readFileSync(join(folder, 'rollback', `${later.tag}.sql`), 'utf8')),
      )();
    const rollback = readFileSync(join(folder, 'rollback', `${TAG}.sql`), 'utf8');
    const roll = () => opened.sqlite.transaction(() => opened.sqlite.exec(rollback))();
    opened.sqlite.exec("INSERT INTO account_reconciliation_unit VALUES ('r2','s',1,1)");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec('DELETE FROM account_reconciliation_unit');
    opened.sqlite.exec("UPDATE account_reconciliation SET kind = 'units' WHERE id = 'r2'");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec("UPDATE account_reconciliation SET kind = 'cash'");
    roll();
    expect(rows()).toEqual(before);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(migrated);
  } finally {
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
