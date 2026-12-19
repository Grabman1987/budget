-- Disposable-copy rollback only. Caller wraps this complete script in a transaction.
-- Refuse retained data: a recorded target account of a planned transfer would be lost.
CREATE TEMP TABLE planned_transfer_target_rollback_guard (n INTEGER CHECK (n = 0));
-- An older rollback must never cross a later applied migration.
INSERT INTO planned_transfer_target_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at > 1797345030857;
INSERT INTO planned_transfer_target_rollback_guard SELECT count(*) FROM expected_payment WHERE target_account_id IS NOT NULL;
ALTER TABLE `expected_payment` DROP COLUMN `target_account_id`;
DELETE FROM __drizzle_migrations WHERE created_at = 1797345030857;
DROP TABLE planned_transfer_target_rollback_guard;
