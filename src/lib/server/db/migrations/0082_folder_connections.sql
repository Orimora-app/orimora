-- Folder shares (backlog/design-folder-share.md): a first-class "folder X → service Y"
-- connection whose external read access rides on a restricted, read-only API key.
--
-- published_only (Threat T1): the v1 read endpoints force `published_at IS NOT NULL`
-- for keys with this flag, regardless of any consumer-supplied status param — so a
-- folder share can never leak drafts. Generic flag on api_keys (one enforcement point).
ALTER TABLE "api_keys" ADD COLUMN "published_only" boolean NOT NULL DEFAULT false;

CREATE TABLE "folder_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL REFERENCES "teams" ("id") ON DELETE cascade,
	"collection_id" uuid NOT NULL REFERENCES "collections" ("id") ON DELETE cascade,
	-- Slice 1: pull targets only ('static_site' | 'cms'). git_mirror (push) stays in
	-- the channel system for now; validated at the app layer (no enum churn).
	"service_type" text NOT NULL,
	-- Every share has a read credential in slice 1 (NOT NULL). Cascade so revoking
	-- the underlying key tears down the connection too.
	"api_key_id" uuid NOT NULL REFERENCES "api_keys" ("id") ON DELETE cascade,
	"options" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_by_id" uuid REFERENCES "users" ("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX "folder_connections_team_idx" ON "folder_connections" ("team_id");
CREATE INDEX "folder_connections_collection_idx" ON "folder_connections" ("collection_id");
CREATE INDEX "folder_connections_api_key_idx" ON "folder_connections" ("api_key_id");
