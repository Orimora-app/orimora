-- Git-mirror as a folder-connection service_type (design-git-mirror-connection.md).
-- git_mirror is PUSH (no read key) — so api_key_id becomes nullable and the push
-- config (repo/branch/path + PAT) lives encrypted in config_encrypted. enabled +
-- last_* drive the auto-pause + status. App-level invariant: static_site/cms →
-- api_key_id NOT NULL, config_encrypted NULL; git_mirror → the reverse.
ALTER TABLE "folder_connections" ALTER COLUMN "api_key_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "folder_connections" ADD COLUMN "config_encrypted" text;
--> statement-breakpoint
ALTER TABLE "folder_connections" ADD COLUMN "enabled" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "folder_connections" ADD COLUMN "last_synced_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "folder_connections" ADD COLUMN "last_error_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "folder_connections" ADD COLUMN "last_error_message" text;
--> statement-breakpoint
-- Rolling-window history for git-mirror auto-pause (decoupled from publishing_deliveries).
CREATE TABLE "git_mirror_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid REFERENCES "folder_connections" ("id") ON DELETE cascade,
	"team_id" uuid NOT NULL REFERENCES "teams" ("id") ON DELETE cascade,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"duration_ms" integer,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "git_mirror_deliveries_connection_created_idx" ON "git_mirror_deliveries" ("connection_id", "created_at");
--> statement-breakpoint
CREATE INDEX "git_mirror_deliveries_team_idx" ON "git_mirror_deliveries" ("team_id");
