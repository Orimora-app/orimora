-- Stable identities at external sign-in providers.
--
-- Until now every sign-in through Google, OIDC or SAML found its account by
-- the address in the token. A provider's address is mutable and can be
-- reassigned; whoever got a provider to assert a foreign address was signed in
-- as that user. This table records the provider's stable subject per account.
-- Once a row exists, sign-in through that provider opens the account by
-- (issuer_key, subject) only.
--
-- Additive. Existing accounts get their row at the next sign-in through the
-- provider, from a verified address.
CREATE TABLE IF NOT EXISTS "user_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"issuer_key" text NOT NULL,
	"subject" text NOT NULL,
	"email_at_link" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk"
		FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_identities_issuer_subject_uq" ON "user_identities" USING btree ("issuer_key","subject");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_identities_issuer_user_uq" ON "user_identities" USING btree ("issuer_key","user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_identities_user_id_idx" ON "user_identities" USING btree ("user_id");
