-- F-05-001: preserve forensic audit trail when an actor user is hard-deleted.
--
-- Pre-fix: audit_events.actor_id was NOT NULL with ON DELETE CASCADE, so
-- deleting a user (e.g. account-deletion confirm path) wiped every audit
-- row they ever produced — including security-relevant ones for OTHER
-- users (e.g. "alice suspended bob"). That is a forensic loss of evidence
-- that survives the actor's deletion request.
--
-- Post-fix: actor_id is nullable + ON DELETE SET NULL. The audit row
-- survives the user; the actor identity is anonymised (null) but the
-- action / metadata / ip / timestamp remain available for forensics.
--
-- team_id keeps ON DELETE CASCADE: when an entire workspace is hard-deleted
-- (GDPR Art. 17 by the team-owner / final admin), the workspace's audit
-- log MUST go too — it is workspace-scoped data, not platform metadata.
-- The schema comment below documents this intentional asymmetry.

ALTER TABLE "audit_events" DROP CONSTRAINT IF EXISTS "audit_events_actor_id_users_id_fk";

ALTER TABLE "audit_events" ALTER COLUMN "actor_id" DROP NOT NULL;

ALTER TABLE "audit_events"
	ADD CONSTRAINT "audit_events_actor_id_users_id_fk"
	FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL;

COMMENT ON COLUMN "audit_events"."actor_id" IS
	'F-05-001: nullable + ON DELETE SET NULL — preserves forensic trail when an actor user is hard-deleted (GDPR Art. 5/30 vs Art. 17). NULL means the actor was deleted; the action + metadata + ip + timestamp are retained.';

COMMENT ON COLUMN "audit_events"."team_id" IS
	'F-05-001: ON DELETE CASCADE intentional — when an entire workspace is hard-deleted, its audit log goes with it (GDPR Art. 17 on workspace data).';
