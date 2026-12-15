-- A deleted collection holds no documents (AK-I-1,
-- audit/2026-12-11-api-key-owner-acl-audit.md).
--
-- Deleting a collection used to leave its documents assigned to it. They
-- vanished from the sidebar but stayed readable through search, direct links
-- and API keys. From this release on, deleting detaches the documents; this
-- migration brings existing rows in line.
--
-- 1. A deleted RESTRICTED collection that still holds documents comes back.
--    Detaching its documents would make them readable for the whole team, so
--    the collection is restored instead, restriction and permissions intact.
--    Its owner can empty it or lift the restriction and delete it again.
UPDATE "collections" AS c
SET "deleted_at" = NULL, "updated_at" = now()
WHERE c."deleted_at" IS NOT NULL
  AND c."is_restricted" = TRUE
  AND EXISTS (SELECT 1 FROM "documents" AS d WHERE d."collection_id" = c."id");
--> statement-breakpoint
-- 2. Documents of every remaining deleted collection lose their assignment.
--    Those collections were unrestricted, so the documents were already
--    readable for the team; nobody gains access. Idempotent.
UPDATE "documents" AS d
SET "collection_id" = NULL, "updated_at" = now()
FROM "collections" AS c
WHERE d."collection_id" = c."id"
  AND c."deleted_at" IS NOT NULL;
