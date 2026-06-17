-- Option A: required-reading targets groups (multi-group), not the legacy
-- `role` scope. Adds the `required_document_groups` join table and migrates
-- existing single-group + role-scoped rows into it.
--
-- Hand-written + idempotent per migrations/README.md (snapshot drift makes
-- `drizzle-kit generate` emit a cumulative, unusable diff).

CREATE TABLE IF NOT EXISTS "required_document_groups" (
	"required_document_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	CONSTRAINT "required_document_groups_required_document_id_group_id_pk" PRIMARY KEY ("required_document_id", "group_id"),
	CONSTRAINT "required_document_groups_required_document_id_required_documents_id_fk" FOREIGN KEY ("required_document_id") REFERENCES "required_documents"("id") ON DELETE CASCADE,
	CONSTRAINT "required_document_groups_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "required_document_groups_group_idx" ON "required_document_groups" ("group_id");
--> statement-breakpoint
-- Migrate existing single-group targets into the join table.
INSERT INTO "required_document_groups" ("required_document_id", "group_id")
SELECT "id", "scope_group_id"
FROM "required_documents"
WHERE "scope" = 'group' AND "scope_group_id" IS NOT NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Migrate legacy role-scope to the matching system group, then mark group-scoped.
-- (Role scope was already non-functional for notifications/affected-counts; this
-- converts it to the closest system group: admin→Admins, member→Members, viewer→Viewers.)
INSERT INTO "required_document_groups" ("required_document_id", "group_id")
SELECT rd."id", g."id"
FROM "required_documents" rd
JOIN "groups" g
	ON g."team_id" = rd."team_id"
	AND g."name" = CASE rd."scope_role"
		WHEN 'admin' THEN 'Admins'
		WHEN 'member' THEN 'Members'
		WHEN 'viewer' THEN 'Viewers'
	END
WHERE rd."scope" = 'role' AND rd."scope_role" IS NOT NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "required_documents" SET "scope" = 'group' WHERE "scope" = 'role';
