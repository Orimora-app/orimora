-- Option C, Phase 2: periodic full-state snapshots of the history log, so
-- reconstruction is nearest-snapshot + window (not replay-from-zero) and old
-- deltas can be GC'd later. See audit/2026-06-28-collaborative-history-design.md.
CREATE TABLE IF NOT EXISTS "document_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"up_to_seq" bigint NOT NULL,
	"state" bytea NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_snapshots_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE cascade,
	CONSTRAINT "document_snapshots_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_snapshots_doc_seq_idx" ON "document_snapshots" ("document_id", "up_to_seq");
