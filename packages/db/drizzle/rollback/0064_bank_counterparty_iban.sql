-- Disposable-copy rollback only. Run the entire script in one transaction.
CREATE TEMP TABLE bank_counterparty_rollback_guard (n INTEGER CHECK (n = 0));
INSERT INTO bank_counterparty_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at > 1797771801874;
INSERT INTO bank_counterparty_rollback_guard SELECT count(*) FROM bank_sync_candidate WHERE counterparty_iban IS NOT NULL;
ALTER TABLE `bank_sync_candidate` DROP COLUMN `counterparty_iban`;
DELETE FROM __drizzle_migrations WHERE created_at = 1797771801874;
DROP TABLE bank_counterparty_rollback_guard;
