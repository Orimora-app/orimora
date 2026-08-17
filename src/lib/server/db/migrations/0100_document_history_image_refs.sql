-- TD-3: captured-refs index for the attachment dereference GC.
-- The collaborative history stores binary Yjs state, which the GC cannot scan
-- for /uploads/... image srcs. This side table records every local image src a
-- document's content EVER contained (captured at persistContent, the single
-- content writer), so the GC can keep history-referenced images alive without
-- reconstructing point-in-time states. Rows die with their document (cascade).
-- Hand-written; see audit/TECH-DEBT.md TD-3.
CREATE TABLE IF NOT EXISTS "document_history_image_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"url_path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_history_image_refs_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE cascade,
	CONSTRAINT "document_history_image_refs_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE cascade,
	CONSTRAINT "document_history_image_refs_doc_url_unique" UNIQUE("document_id","url_path")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_history_image_refs_team_idx" ON "document_history_image_refs" ("team_id");
