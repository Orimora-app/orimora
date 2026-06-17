-- Optional pointers to the team's "brain" collections, used by the MCP
-- tools quick_capture and journal_append. Both columns are nullable —
-- without them the corresponding tools simply return a "not configured"
-- error instead of guessing a target. ON DELETE SET NULL keeps the team
-- row alive when the referenced collection gets deleted.

ALTER TABLE "teams"
	ADD COLUMN IF NOT EXISTS "inbox_collection_id" uuid;

ALTER TABLE "teams"
	ADD COLUMN IF NOT EXISTS "journal_collection_id" uuid;

ALTER TABLE "teams"
	ADD CONSTRAINT "teams_inbox_collection_id_fk"
	FOREIGN KEY ("inbox_collection_id")
	REFERENCES "collections" ("id")
	ON DELETE SET NULL;

ALTER TABLE "teams"
	ADD CONSTRAINT "teams_journal_collection_id_fk"
	FOREIGN KEY ("journal_collection_id")
	REFERENCES "collections" ("id")
	ON DELETE SET NULL;
