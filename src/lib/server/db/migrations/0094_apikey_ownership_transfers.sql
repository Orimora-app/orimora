-- E7: API-key ownership transfer (double-opt-in handover of a key's owner-binding).
-- See audit/2026-06-28-apikey-ownership-transfer-design.md. Hand-written (not
-- drizzle-kit generated) per the snapshot-drift note in migrations/README.md.
DO $$ BEGIN
	CREATE TYPE "api_key_ownership_transfer_status" AS ENUM ('pending', 'accepted', 'cancelled', 'expired');
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "api_key_ownership_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"from_user_id" uuid,
	"to_user_id" uuid NOT NULL,
	"created_by_id" uuid,
	"status" "api_key_ownership_transfer_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "akot_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "api_keys"("id") ON DELETE cascade,
	CONSTRAINT "akot_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE cascade,
	CONSTRAINT "akot_from_user_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "users"("id") ON DELETE set null,
	CONSTRAINT "akot_to_user_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE cascade,
	CONSTRAINT "akot_created_by_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE set null
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "akot_key_idx" ON "api_key_ownership_transfers" ("api_key_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "akot_to_user_idx" ON "api_key_ownership_transfers" ("to_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "akot_team_idx" ON "api_key_ownership_transfers" ("team_id");--> statement-breakpoint
-- Hard backstop for "at most one pending transfer per key" (the service also
-- guards this in the initiate transaction). Partial unique index — Drizzle
-- cannot express the WHERE predicate, so it lives only here.
CREATE UNIQUE INDEX IF NOT EXISTS "akot_one_pending_per_key" ON "api_key_ownership_transfers" ("api_key_id") WHERE "status" = 'pending';
