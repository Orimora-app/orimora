-- F-05-015: constrain required_documents.scope to its two valid values.
-- Normalise any legacy/invalid value first (e.g. a stray 'role' row that pre-dates
-- Option A) so the constraint can be added without violating existing data. 'team'
-- is the fail-safe default (required reading must not silently apply to no one).
UPDATE "required_documents" SET "scope" = 'team' WHERE "scope" NOT IN ('team', 'group');
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "required_documents" ADD CONSTRAINT "required_documents_scope_check" CHECK ("scope" IN ('team', 'group'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
