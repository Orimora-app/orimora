DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'notification_type') THEN
    CREATE TYPE notification_type AS ENUM (
      'document_updated','document_published','document_mentioned',
      'collection_updated','invite_accepted','member_joined'
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  type        notification_type NOT NULL,
  entity_id   uuid,
  entity_type text,
  actor_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  body        text NOT NULL,
  url         text,
  read        boolean NOT NULL DEFAULT false,
  email_sent  boolean NOT NULL DEFAULT false,
  created_at  timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id);
CREATE INDEX IF NOT EXISTS notifications_team_idx ON notifications(team_id);
CREATE INDEX IF NOT EXISTS notifications_read_idx ON notifications(user_id, read);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app      boolean NOT NULL DEFAULT true,
  email       boolean NOT NULL DEFAULT true,
  muted_types text    NOT NULL DEFAULT '[]',
  updated_at  timestamp with time zone NOT NULL DEFAULT now()
);
