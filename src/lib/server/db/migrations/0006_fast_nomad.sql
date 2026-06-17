CREATE TABLE "point_rules" (
	"action" text PRIMARY KEY NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"cooldown_minutes" integer DEFAULT 0 NOT NULL,
	"max_per_day" integer DEFAULT 0 NOT NULL,
	"description" text
);
--> statement-breakpoint
ALTER TABLE "badges" ADD COLUMN "condition_type" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "badges" ADD COLUMN "condition_event" text;--> statement-breakpoint
ALTER TABLE "badges" ADD COLUMN "condition_threshold" integer DEFAULT 1 NOT NULL;