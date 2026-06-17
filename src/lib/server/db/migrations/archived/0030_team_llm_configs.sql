CREATE TABLE IF NOT EXISTS "team_llm_configs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "team_id" uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "label" text NOT NULL,
  "provider" text NOT NULL,
  "base_url" text,
  "model" text NOT NULL,
  "encrypted_api_key" text,
  "is_default" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "llm_configs_team_id_idx" ON "team_llm_configs"("team_id");
