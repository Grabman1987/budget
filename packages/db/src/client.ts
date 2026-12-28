import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { assertSameBalances, BALANCE_CHANGE_MARKER, balanceFingerprint } from './balance-guard';
import { registerBookingSearch } from './repos/booking-search';
import { ensureLedgerVersionTriggers } from './repos/ledger-version';
import { moduleRelativePath } from './paths';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema>;

export interface OpenedDatabase {
  db: Db;
  /** The underlying connection (pragmas, backups, closing). */
  sqlite: Database.Database;
  close: () => void;
}

/** Folder with the generated SQL migrations. Override with `BUDGET_MIGRATIONS_DIR` in bundles. */
export const defaultMigrationsFolder = (): string =>
  process.env['BUDGET_MIGRATIONS_DIR'] ?? moduleRelativePath(import.meta.url, '../drizzle');

/**
 * Open a SQLite database with the settings the app relies on: WAL (Litestream), enforced foreign
 * keys, a busy timeout. `':memory:'` is used by tests.
 */
export function openDatabase(path: string): OpenedDatabase {
  const sqlite = new Database(path);
  if (path !== ':memory:') sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  registerBookingSearch(sqlite);
  const db = drizzle(sqlite, { schema });
  return { db, sqlite, close: () => sqlite.close() };
}

/**
 * Read-only handle on an existing database file (a restored copy under test). Nothing is written,
 * the journal mode is left as it is and a missing file is an error instead of a new database.
 */
export function openReadonlyDatabase(path: string): OpenedDatabase {
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  registerBookingSearch(sqlite);
  const db = drizzle(sqlite, { schema });
  return { db, sqlite, close: () => sqlite.close() };
}

/** The better-sqlite3 connection under a Drizzle handle (`drizzle()` sets `$client`). */
export const sqliteOf = (db: Db): Database.Database =>
  (db as Db & { $client: Database.Database }).$client;

function assertForeignKeys(db: Db): void {
  const problems = db.all(sql`PRAGMA foreign_key_check`);
  if (problems.length > 0) {
    throw new Error(
      `Migration left ${problems.length} foreign key violation(s): ${JSON.stringify(problems.slice(0, 5))}`,
    );
  }
}

/**
 * Drizzle's `migrate` with the same table, order and hashes, plus checks before the COMMIT:
 * Drizzle commits by itself, so a comparison after it would come too late. Returns whether
 * anything was pending.
 */
function applyMigrations(db: Db, migrationsFolder: string): boolean {
  const migrations = readMigrationFiles({ migrationsFolder });
  db.run(
    sql`CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
  );
  const last = db.get<{ at: number | string } | undefined>(
    sql`SELECT created_at AS at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`,
  );
  const pending = migrations.filter((m) => !last || Number(last.at) < m.folderMillis);
  if (pending.length === 0) return false;
  // IMMEDIATE: nobody else writes between the first fingerprint and the commit.
  db.run(sql`BEGIN IMMEDIATE`);
  try {
    let before = balanceFingerprint(db);
    for (const migration of pending) {
      const declared = migration.sql.some((s) =>
        s.split(/\r?\n/).some((line) => line.trim() === BALANCE_CHANGE_MARKER),
      );
      // Only the declared migration may move money; the ones before it are compared first.
      if (declared) assertSameBalances(before, balanceFingerprint(db));
      for (const statement of migration.sql) db.run(sql.raw(statement));
      db.run(
        sql`INSERT INTO __drizzle_migrations ("hash", "created_at") VALUES (${migration.hash}, ${migration.folderMillis})`,
      );
      if (declared) before = balanceFingerprint(db);
    }
    assertSameBalances(before, balanceFingerprint(db));
    assertForeignKeys(db);
    db.run(sql`COMMIT`);
  } catch (error) {
    // Some SQLite errors (disk full) have already ended the transaction.
    if (sqliteOf(db).inTransaction) db.run(sql`ROLLBACK`);
    throw error;
  }
  return true;
}

/**
 * Apply pending migrations. Foreign keys are off while they run: SQLite's recommended way to
 * rebuild tables (a parent table is dropped and re-created while child rows point to it; deferred
 * checks would count that as a violation). `foreign_key_check` must be empty and no balance may
 * have moved (`balance-guard.ts`), else everything is rolled back and the start fails loudly.
 */
export function migrateDatabase(db: Db, migrationsFolder = defaultMigrationsFolder()): void {
  db.run(sql`PRAGMA foreign_keys = OFF`);
  try {
    const migrated = applyMigrations(db, migrationsFolder);
    // Covers tables a later migration added or rebuilt (a rebuild drops the table's triggers).
    ensureLedgerVersionTriggers(sqliteOf(db));
    if (!migrated) assertForeignKeys(db);
  } finally {
    db.run(sql`PRAGMA foreign_keys = ON`);
  }
}

let migratedTemplate: Buffer | undefined;

/**
 * Fresh in-memory database with all migrations applied. Migrating takes ~0.4 s, so each test
 * process migrates once and every further database is a copy of that image (~0.3 ms).
 */
export function createTestDatabase(): OpenedDatabase {
  if (!migratedTemplate) {
    const template = openDatabase(':memory:');
    migrateDatabase(template.db);
    migratedTemplate = template.sqlite.serialize();
    template.close();
  }
  const sqlite = new Database(migratedTemplate);
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  registerBookingSearch(sqlite);
  const db = drizzle(sqlite, { schema });
  return { db, sqlite, close: () => sqlite.close() };
}
