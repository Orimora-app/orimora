-- F-05-003: stop comment-self-cascade from erasing replies authored by
-- OTHER users when a root comment is deleted.
--
-- Pre-fix: comments.parent_comment_id was ON DELETE CASCADE. When user A
-- deleted their root comment, every reply by user B/C/D under that thread
-- physically vanished. Two distinct harms:
--   1. UX: third parties lose their contributions without action or notice.
--   2. GDPR: erasure-by-A overrides retention-by-B; A's right to erasure
--      should not cascade onto B's content.
--
-- Post-fix: tombstone via `deleted_at` column. The service layer (see
-- `deleteComment` in src/lib/server/services/comments.ts) checks whether
-- a root comment has replies; if yes it sets `deleted_at = NOW()` and
-- replaces `content` with a placeholder. If no, it physically deletes.
--
-- The cascade itself is intentionally kept on the FK — physical delete of
-- a leaf comment (no replies) still cascades naturally if a future tool
-- introduces nested replies. The tombstone is the *primary* defense; the
-- cascade is the safety net.

ALTER TABLE "comments"
	ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;

-- Partial index for the common "active comments" path. Avoids bloating the
-- index with already-tombstoned rows.
CREATE INDEX IF NOT EXISTS "comments_active_idx"
	ON "comments" ("document_id")
	WHERE "deleted_at" IS NULL;

COMMENT ON COLUMN "comments"."deleted_at" IS
	'F-05-003: tombstone timestamp for root comments with replies. NULL = active. Non-NULL = soft-deleted; content is replaced with a placeholder so reply authorship survives. Leaf comments are still hard-deleted in the service layer.';
