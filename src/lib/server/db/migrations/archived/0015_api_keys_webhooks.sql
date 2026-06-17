-- API Keys
CREATE TABLE IF NOT EXISTS api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id      uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  key_prefix   text NOT NULL,
  last_used_at timestamp with time zone,
  revoked_at   timestamp with time zone,
  created_at   timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_keys_team_idx ON api_keys(team_id);
CREATE INDEX IF NOT EXISTS api_keys_user_idx ON api_keys(user_id);

-- Webhooks
CREATE TABLE IF NOT EXISTS webhooks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id          uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  created_by_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  name             text NOT NULL,
  url              text NOT NULL,
  secret           text NOT NULL,
  events           text NOT NULL DEFAULT '[]',
  enabled          boolean NOT NULL DEFAULT true,
  last_delivery_at timestamp with time zone,
  created_at       timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhooks_team_idx ON webhooks(team_id);
