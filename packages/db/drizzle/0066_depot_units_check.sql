CREATE TABLE `account_reconciliation_unit` (
	`reconciliation_id` text NOT NULL,
	`security_id` text NOT NULL,
	`units_e8` integer NOT NULL,
	`app_units_e8` integer NOT NULL,
	PRIMARY KEY(`reconciliation_id`, `security_id`),
	FOREIGN KEY (`reconciliation_id`) REFERENCES `account_reconciliation`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`security_id`) REFERENCES `security`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `account_reconciliation` ADD COLUMN `kind` text DEFAULT 'cash' NOT NULL CHECK (
  `kind` IN ('cash', 'units')
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `ledger_version_account_reconciliation_unit_ai` AFTER INSERT ON `account_reconciliation_unit` BEGIN UPDATE `ledger_version` SET `version` = `version` + 1 WHERE `id` = 1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `ledger_version_account_reconciliation_unit_au` AFTER UPDATE ON `account_reconciliation_unit` BEGIN UPDATE `ledger_version` SET `version` = `version` + 1 WHERE `id` = 1; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `ledger_version_account_reconciliation_unit_ad` AFTER DELETE ON `account_reconciliation_unit` BEGIN UPDATE `ledger_version` SET `version` = `version` + 1 WHERE `id` = 1; END;
