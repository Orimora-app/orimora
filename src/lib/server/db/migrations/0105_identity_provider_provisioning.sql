-- Account creation through a team's single sign-on provider.
--
-- `auto_provision`: the first sign-in of an unknown person through this
-- provider creates their account in the team, also while registration is
-- closed. Off by default: only existing or invited accounts sign in.
-- `default_group`: the system group such an account (and an existing account
-- that joins the team through this provider) is placed in. Until now these
-- accounts had no group, and with it no rights, until the next server start.
--
-- Additive with defaults, so existing rows and a code rollback are unaffected.
ALTER TABLE "identity_providers" ADD COLUMN IF NOT EXISTS "auto_provision" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "identity_providers" ADD COLUMN IF NOT EXISTS "default_group" text DEFAULT 'Viewers' NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "identity_providers" ADD CONSTRAINT "identity_providers_default_group_check"
		CHECK ("default_group" in ('Viewers', 'Members', 'Editors'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
