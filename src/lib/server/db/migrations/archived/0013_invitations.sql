DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'invitation_status') THEN
    CREATE TYPE invitation_status AS ENUM ('pending', 'accepted', 'revoked');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "invitations" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "team_id"        uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "email"          text NOT NULL,
  "token_hash"     text NOT NULL UNIQUE,
  "status"         invitation_status NOT NULL DEFAULT 'pending',
  "invited_by_id"  uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "role"           text NOT NULL DEFAULT 'member',
  "expires_at"     timestamp with time zone NOT NULL,
  "accepted_at"    timestamp with time zone,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "allowed_domains" text;
