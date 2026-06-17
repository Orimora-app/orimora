CREATE TABLE IF NOT EXISTS "document_links" (
	"source_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"target_id" uuid NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
	"team_id"   uuid NOT NULL REFERENCES "teams"("id")     ON DELETE CASCADE,
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	CONSTRAINT "document_links_pkey" PRIMARY KEY ("source_id", "target_id")
);
CREATE INDEX IF NOT EXISTS "document_links_target_idx" ON "document_links"("target_id");
CREATE INDEX IF NOT EXISTS "document_links_team_idx"   ON "document_links"("team_id");
