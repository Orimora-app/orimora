-- OWN-1: explicit protected team owner.
-- Adds `teams.owner_user_id` — the one principal that cannot be suspended,
-- demoted or removed except via an explicit ownership transfer. Distinct from
-- `users.is_system_admin` (capability bypass). The FK is declared here (not in
-- the Drizzle schema) to avoid the circular import `teams ↔ users`.
ALTER TABLE "teams" ADD COLUMN "owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_owner_user_id_users_id_fk"
	FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
-- Backfill existing teams: the earliest-created system admin of the team, or —
-- if none — the earliest-created member. Exactly one row is chosen per team;
-- ambiguous cases are operationally correctable (see owner-recovery runbook).
UPDATE "teams" t SET "owner_user_id" = (
	SELECT u.id FROM "users" u
	WHERE u.team_id = t.id
	ORDER BY (u.is_system_admin = false) ASC, u.created_at ASC
	LIMIT 1
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_owner_user_id_idx" ON "teams" ("owner_user_id");
