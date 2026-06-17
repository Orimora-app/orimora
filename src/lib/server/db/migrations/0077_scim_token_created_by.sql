-- A3-L-5: record which admin created each SCIM token, so off-boarding can audit
-- and rotate the tokens a departing admin issued. SET NULL on the admin's
-- deletion — the token is team-scoped and survives.
ALTER TABLE "scim_tokens" ADD COLUMN IF NOT EXISTS "created_by_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "scim_tokens" ADD CONSTRAINT "scim_tokens_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;
