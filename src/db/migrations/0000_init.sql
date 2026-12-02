CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`template_id` text NOT NULL,
	`template_version` integer NOT NULL,
	`form_data` text,
	`email` text,
	`price_cents` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`pdf_key` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT "orders_status_check" CHECK(status IN ('draft', 'awaiting_payment', 'paid', 'delivered', 'expired')),
	CONSTRAINT "orders_price_check" CHECK("orders"."price_cents" >= 0),
	CONSTRAINT "orders_template_version_check" CHECK("orders"."template_version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_token_hash_unique` ON `orders` (`token_hash`);--> statement-breakpoint
CREATE INDEX `orders_expires_at_idx` ON `orders` (`expires_at`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_ref` text NOT NULL,
	`method` text DEFAULT 'pix' NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`paid_at` integer,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "payments_status_check" CHECK(status IN ('pending', 'paid', 'failed', 'refunded')),
	CONSTRAINT "payments_provider_check" CHECK(provider IN ('mercadopago', 'asaas')),
	CONSTRAINT "payments_method_check" CHECK(method IN ('pix')),
	CONSTRAINT "payments_amount_check" CHECK("payments"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payments_provider_ref_unique` ON `payments` (`provider_ref`);--> statement-breakpoint
CREATE INDEX `payments_order_id_idx` ON `payments` (`order_id`);