-- Disposable-copy rollback only. Caller wraps this complete script in a transaction.
-- Refuse retained data: a check by quantity would turn into a cash check without its lines.
CREATE TEMP TABLE depot_units_check_rollback_guard (n INTEGER CHECK (n = 0));
-- An older rollback must never cross a later applied migration.
INSERT INTO depot_units_check_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at > 1798455439888;
INSERT INTO depot_units_check_rollback_guard SELECT count(*) FROM account_reconciliation WHERE kind <> 'cash';
INSERT INTO depot_units_check_rollback_guard SELECT count(*) FROM account_reconciliation_unit;
DROP TABLE `account_reconciliation_unit`;
ALTER TABLE `account_reconciliation` DROP COLUMN `kind`;
DELETE FROM __drizzle_migrations WHERE created_at = 1798455439888;
DROP TABLE depot_units_check_rollback_guard;
