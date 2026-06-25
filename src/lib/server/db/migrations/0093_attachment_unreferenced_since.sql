-- Attachment dereference GC (mark-and-sweep). Tracks when an attachment was last
-- observed unreferenced by any document/revision content. NULL = referenced, or
-- not yet evaluated. The two-phase sweep deletes rows whose flag is older than the
-- grace window (see `sweepDereferencedAttachments` in services/attachments.ts).
-- The partial index keeps the mark/sweep scan cheap — only flagged rows are indexed.
ALTER TABLE "attachments" ADD COLUMN "unreferenced_since" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_unreferenced_since_idx"
	ON "attachments" ("unreferenced_since") WHERE "unreferenced_since" IS NOT NULL;
