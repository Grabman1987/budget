-- Disposable-copy rollback only. Caller wraps this complete script in a transaction.
-- Refuse retained data: a recorded monthly interval would be lost.
CREATE TEMP TABLE expected_interval_months_rollback_guard (n INTEGER CHECK (n = 0));
-- An older rollback must never cross a later applied migration.
INSERT INTO expected_interval_months_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at > 1797769496276;
INSERT INTO expected_interval_months_rollback_guard SELECT count(*) FROM expected_payment WHERE interval_months IS NOT NULL;
ALTER TABLE `expected_payment` DROP COLUMN `interval_months`;
DELETE FROM __drizzle_migrations WHERE created_at = 1797769496276;
DROP TABLE expected_interval_months_rollback_guard;
