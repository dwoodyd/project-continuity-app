CREATE TABLE `mcp_authorization_codes` (
	`id` varchar(36) NOT NULL,
	`codeHash` varchar(64) NOT NULL,
	`userId` int NOT NULL,
	`clientId` varchar(64) NOT NULL,
	`grantId` varchar(36) NOT NULL,
	`redirectUri` text NOT NULL,
	`scope` varchar(80) NOT NULL,
	`resource` varchar(500) NOT NULL,
	`codeChallenge` varchar(128) NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`consumedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `mcp_authorization_codes_id` PRIMARY KEY(`id`),
	CONSTRAINT `mcp_authorization_codes_codeHash_unique` UNIQUE(`codeHash`)
);
--> statement-breakpoint
CREATE TABLE `mcp_authorization_requests` (
	`id` varchar(64) NOT NULL,
	`userId` int,
	`clientId` varchar(64) NOT NULL,
	`redirectUri` text NOT NULL,
	`state` text,
	`scope` varchar(80) NOT NULL,
	`resource` varchar(500) NOT NULL,
	`codeChallenge` varchar(128) NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `mcp_authorization_requests_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `mcp_oauth_clients` (
	`id` varchar(64) NOT NULL,
	`name` varchar(160) NOT NULL,
	`redirectUris` text NOT NULL,
	`tokenEndpointAuthMethod` varchar(32) NOT NULL DEFAULT 'none',
	`clientSecretHash` varchar(64),
	`clientSecretExpiresAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`lastUsedAt` timestamp,
	`revokedAt` timestamp,
	CONSTRAINT `mcp_oauth_clients_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `mcp_oauth_grants` (
	`id` varchar(36) NOT NULL,
	`userId` int NOT NULL,
	`clientId` varchar(64) NOT NULL,
	`scope` varchar(80) NOT NULL,
	`resource` varchar(500) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`lastUsedAt` timestamp,
	`revokedAt` timestamp,
	CONSTRAINT `mcp_oauth_grants_id` PRIMARY KEY(`id`),
	CONSTRAINT `mcp_oauth_grants_user_client_unique` UNIQUE(`userId`,`clientId`)
);
--> statement-breakpoint
CREATE TABLE `mcp_refresh_tokens` (
	`id` varchar(36) NOT NULL,
	`tokenHash` varchar(64) NOT NULL,
	`userId` int NOT NULL,
	`clientId` varchar(64) NOT NULL,
	`grantId` varchar(36) NOT NULL,
	`scope` varchar(80) NOT NULL,
	`resource` varchar(500) NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`lastUsedAt` timestamp,
	`revokedAt` timestamp,
	`replacedById` varchar(36),
	CONSTRAINT `mcp_refresh_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `mcp_refresh_tokens_tokenHash_unique` UNIQUE(`tokenHash`)
);
--> statement-breakpoint
ALTER TABLE `mcp_authorization_codes` ADD CONSTRAINT `mcp_authorization_codes_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_authorization_codes` ADD CONSTRAINT `mcp_authorization_codes_clientId_mcp_oauth_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `mcp_oauth_clients`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_authorization_codes` ADD CONSTRAINT `mcp_authorization_codes_grantId_mcp_oauth_grants_id_fk` FOREIGN KEY (`grantId`) REFERENCES `mcp_oauth_grants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_authorization_requests` ADD CONSTRAINT `mcp_authorization_requests_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_authorization_requests` ADD CONSTRAINT `mcp_authorization_requests_clientId_mcp_oauth_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `mcp_oauth_clients`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_oauth_grants` ADD CONSTRAINT `mcp_oauth_grants_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_oauth_grants` ADD CONSTRAINT `mcp_oauth_grants_clientId_mcp_oauth_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `mcp_oauth_clients`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_refresh_tokens` ADD CONSTRAINT `mcp_refresh_tokens_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_refresh_tokens` ADD CONSTRAINT `mcp_refresh_tokens_clientId_mcp_oauth_clients_id_fk` FOREIGN KEY (`clientId`) REFERENCES `mcp_oauth_clients`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `mcp_refresh_tokens` ADD CONSTRAINT `mcp_refresh_tokens_grantId_mcp_oauth_grants_id_fk` FOREIGN KEY (`grantId`) REFERENCES `mcp_oauth_grants`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `mcp_authorization_codes_expires_idx` ON `mcp_authorization_codes` (`expiresAt`);--> statement-breakpoint
CREATE INDEX `mcp_authorization_requests_expires_idx` ON `mcp_authorization_requests` (`expiresAt`);--> statement-breakpoint
CREATE INDEX `mcp_oauth_grants_user_active_idx` ON `mcp_oauth_grants` (`userId`,`revokedAt`);--> statement-breakpoint
CREATE INDEX `mcp_refresh_tokens_grant_active_idx` ON `mcp_refresh_tokens` (`grantId`,`revokedAt`);--> statement-breakpoint
CREATE INDEX `mcp_refresh_tokens_user_active_idx` ON `mcp_refresh_tokens` (`userId`,`revokedAt`);