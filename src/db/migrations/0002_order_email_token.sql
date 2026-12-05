ALTER TABLE `orders` ADD `email_token_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `orders_email_token_hash_unique` ON `orders` (`email_token_hash`);