ALTER TABLE "teams" ADD COLUMN "gamification_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gamification_opt_out" boolean DEFAULT false NOT NULL;