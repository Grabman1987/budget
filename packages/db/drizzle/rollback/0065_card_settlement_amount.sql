-- Disposable-copy rollback only. Caller wraps this complete script in a transaction.
-- Refuse retained data: a chosen amount source would be lost.
CREATE TEMP TABLE card_settlement_amount_rollback_guard (n INTEGER CHECK (n = 0));
-- An older rollback must never cross a later applied migration.
INSERT INTO card_settlement_amount_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at > 1798387200000;
INSERT INTO card_settlement_amount_rollback_guard SELECT count(*) FROM expected_payment WHERE amount_source <> 'fixed';
ALTER TABLE `expected_payment` DROP COLUMN `amount_source`;
DELETE FROM __drizzle_migrations WHERE created_at = 1798387200000;
DROP TABLE card_settlement_amount_rollback_guard;
