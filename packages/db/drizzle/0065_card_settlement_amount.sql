ALTER TABLE `expected_payment` ADD COLUMN `amount_source` text DEFAULT 'fixed' NOT NULL CHECK (
  `amount_source` IN ('fixed', 'card_balance', 'statement')
);
