CREATE TABLE `member_tasks` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`taskId` varchar(120) NOT NULL,
	`title` varchar(500) NOT NULL,
	`payload` text NOT NULL,
	`status` enum('open','completed','archived') NOT NULL DEFAULT 'open',
	`scheduledDate` varchar(10) NOT NULL,
	`projection` enum('today','tomorrow') NOT NULL DEFAULT 'today',
	`origin` varchar(80) NOT NULL DEFAULT 'app',
	`version` int NOT NULL DEFAULT 1,
	`completedAt` timestamp,
	`archivedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `member_tasks_id` PRIMARY KEY(`id`),
	CONSTRAINT `member_tasks_user_task_unique` UNIQUE(`userId`,`taskId`)
);
--> statement-breakpoint
CREATE TABLE `task_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`taskId` varchar(120) NOT NULL,
	`eventType` varchar(80) NOT NULL,
	`fromDate` varchar(10),
	`toDate` varchar(10),
	`snapshot` text NOT NULL,
	`metadata` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `task_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `member_tasks` ADD CONSTRAINT `member_tasks_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `task_events` ADD CONSTRAINT `task_events_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `member_tasks_user_status_date_idx` ON `member_tasks` (`userId`,`status`,`scheduledDate`);--> statement-breakpoint
CREATE INDEX `member_tasks_user_projection_date_idx` ON `member_tasks` (`userId`,`projection`,`scheduledDate`);--> statement-breakpoint
CREATE INDEX `task_events_user_created_idx` ON `task_events` (`userId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `task_events_user_task_created_idx` ON `task_events` (`userId`,`taskId`,`createdAt`);