-- Idle-session timeout (F-01-006, security.mdc S-02).
--
-- Adds `last_activity_at` to `sessions`, defaulted to NOW() so existing
-- live sessions are not killed by the migration — the idle clock effectively
-- starts ticking at deploy time. New sessions get NOW() automatically via
-- the default; `validateSession` then bumps the column on each authenticated
-- request, throttled SQL-side via
--   UPDATE ... WHERE last_activity_at < NOW() - interval '5 minutes'
-- so the row is touched at most once per 5 min per session (no DB hot-spot).
--
-- The B-tree index supports the cleanup cron's range scan
--   WHERE last_activity_at < NOW() - interval '7 days'
-- which becomes meaningful once the table grows past a few thousand rows.
-- IF NOT EXISTS guards make the migration safely re-runnable.

ALTER TABLE "sessions"
	ADD COLUMN IF NOT EXISTS "last_activity_at" timestamp with time zone NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS "sessions_last_activity_at_idx"
	ON "sessions" ("last_activity_at");
