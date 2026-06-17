-- A3-M-36: enforce exactly one public share per (document, team) so createShare
-- can upsert via ON CONFLICT instead of a racy select-then-insert (which could
-- leave a duplicate share row that revoke would then miss).
--
-- De-dupe first: keep the OLDEST share per (document_id, team_id), drop the rest,
-- so the unique index can be created on a possibly-already-dirty table.
DELETE FROM "shares" s
USING "shares" keep
WHERE s."document_id" = keep."document_id"
  AND s."team_id" = keep."team_id"
  AND (
    keep."created_at" < s."created_at"
    OR (keep."created_at" = s."created_at" AND keep."id" < s."id")
  );
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shares_document_team_unique" ON "shares" USING btree ("document_id","team_id");
