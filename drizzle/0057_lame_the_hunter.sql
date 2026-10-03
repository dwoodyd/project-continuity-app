CREATE TABLE `assistant_tokens` (
	`id` varchar(36) NOT NULL,
	`userId` int NOT NULL,
	`label` varchar(80) NOT NULL,
	`tokenHash` varchar(64) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`lastUsedAt` timestamp,
	`revokedAt` timestamp,
	CONSTRAINT `assistant_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `assistant_tokens_hash_unique` UNIQUE(`tokenHash`)
);
--> statement-breakpoint
CREATE TABLE `threads` (
	`id` varchar(36) NOT NULL,
	`userId` int NOT NULL,
	`slug` varchar(64) NOT NULL,
	`title` varchar(80) NOT NULL,
	`state` varchar(600) NOT NULL DEFAULT '',
	`nextAction` varchar(200) NOT NULL DEFAULT '',
	`hardDate` varchar(10),
	`hardDateLabel` varchar(80),
	`category` enum('work','home','health','money','creative','people','other') NOT NULL DEFAULT 'other',
	`parked` boolean NOT NULL DEFAULT false,
	`order` int NOT NULL DEFAULT 0,
	`touchedAt` timestamp NOT NULL DEFAULT (now()),
	`source` varchar(80) NOT NULL DEFAULT 'app',
	`version` int NOT NULL DEFAULT 1,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `threads_id` PRIMARY KEY(`id`),
	CONSTRAINT `threads_user_slug_unique` UNIQUE(`userId`,`slug`)
);
--> statement-breakpoint
ALTER TABLE `assistant_tokens` ADD CONSTRAINT `assistant_tokens_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `threads` ADD CONSTRAINT `threads_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `assistant_tokens_user_active_idx` ON `assistant_tokens` (`userId`,`revokedAt`);--> statement-breakpoint
CREATE INDEX `threads_user_parked_order_idx` ON `threads` (`userId`,`parked`,`order`);--> statement-breakpoint
CREATE INDEX `threads_user_hard_date_idx` ON `threads` (`userId`,`hardDate`);