import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMigrationsFolder, migrateDatabase, openDatabase } from './client';

const TAG = '0064_bank_counterparty_iban';

it('0064 preserves staged rows, adds a nullable IBAN and rolls back guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-counterparty-'));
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
      INSERT INTO bank_sync_candidate (id,account_id,dedupe_key,date,amount_cents,currency,memo,raw_payee)
        VALUES ('b','a','synthetic','2026-01-02',1234,'EUR','Synthetic text','Synthetic shop');
    `);
    const rows = () => opened.sqlite.prepare('SELECT * FROM bank_sync_candidate').all();
    const before = rows() as Record<string, unknown>[];
    migrateDatabase(opened.db);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(before.map((r) => ({ ...r, counterparty_iban: null })));
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    // Roll back newer migrations first, as required by the 0064 guard.
    for (const later of journal.entries.filter((e) => e.idx > added.idx).reverse())
      opened.sqlite.transaction(() =>
        opened.sqlite.exec(readFileSync(join(folder, 'rollback', `${later.tag}.sql`), 'utf8')),
      )();
    const rollback = readFileSync(join(folder, 'rollback', `${TAG}.sql`), 'utf8');
    const roll = () => opened.sqlite.transaction(() => opened.sqlite.exec(rollback))();
    opened.sqlite.exec("UPDATE bank_sync_candidate SET counterparty_iban = 'AT611904300234573201'");
    expect(roll).toThrow(/CHECK/);
    opened.sqlite.exec('UPDATE bank_sync_candidate SET counterparty_iban = NULL');
    roll();
    expect(rows()).toEqual(before);
    expect(opened.sqlite.pragma('foreign_key_check')).toEqual([]);
    migrateDatabase(opened.db);
    expect(rows()).toEqual(before.map((r) => ({ ...r, counterparty_iban: null })));
  } finally {
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
