ALTER TABLE `expected_payment` ADD COLUMN `interval_months` integer CHECK (
  `interval_months` IS NULL OR
  (`rhythm` = 'monthly' AND typeof(`interval_months`) = 'integer' AND `interval_months` BETWEEN 2 AND 11)
);
