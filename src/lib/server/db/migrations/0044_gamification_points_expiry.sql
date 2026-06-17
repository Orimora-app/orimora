-- Optional point expiry for gamification leaderboards & XP scores.
-- NULL = points never expire (default, preserves existing behavior).
-- Positive integer = points older than N days are excluded from XP / leaderboard / total_points badge evaluation.
-- Streaks, count-based badges and already-earned badges are NOT affected.

ALTER TABLE "teams"
	ADD COLUMN IF NOT EXISTS "gamification_points_expiry_days" integer;

-- Helper index: most expiry-aware queries scope by team_id and filter by created_at.
-- The existing point_events_team_id_idx covers team scope; this composite index
-- keeps the expiry filter cheap on busy teams.
CREATE INDEX IF NOT EXISTS "point_events_team_created_at_idx"
	ON "point_events" ("team_id", "created_at" DESC);
