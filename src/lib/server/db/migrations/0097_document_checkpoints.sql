-- Option C, Phase 4: named, restorable checkpoints (milestones) in the history.
-- See audit/2026-06-28-collaborative-history-design.md. Hand-written.
CREATE TABLE IF NOT EXISTS "document_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"label" text NOT NULL,
	"at_seq" bigint NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_checkpoints_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE cascade,
	CONSTRAINT "document_checkpoints_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE cascade,
	CONSTRAINT "document_checkpoints_created_by_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE set null
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_checkpoints_doc_idx" ON "document_checkpoints" ("document_id");
