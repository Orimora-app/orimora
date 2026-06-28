-- Option C, Phase 1: append-only Yjs-update log = collaborative document history.
-- See audit/2026-06-28-collaborative-history-design.md. Hand-written per the
-- snapshot-drift note in migrations/README.md.
DO $$ BEGIN
	CREATE TYPE "document_update_origin" AS ENUM ('editor', 'mcp', 'rest', 'restore', 'import', 'system');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "document_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"author_user_id" uuid,
	"origin" "document_update_origin" NOT NULL,
	"update" bytea NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_updates_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE cascade,
	CONSTRAINT "document_updates_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE cascade,
	CONSTRAINT "document_updates_author_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE set null
);--> statement-breakpoint
-- Per-document replay order (the global seq subsequence for one document).
CREATE INDEX IF NOT EXISTS "document_updates_doc_seq_idx" ON "document_updates" ("document_id", "seq");
