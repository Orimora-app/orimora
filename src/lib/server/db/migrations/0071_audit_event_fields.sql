-- E3.1: enrich audit events with forensic + triage fields and add the two
-- most common composite query indexes. Idempotent.
ALTER TABLE "audit_events" ADD COLUMN IF NOT EXISTS "user_agent" text;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN IF NOT EXISTS "correlation_id" text;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN IF NOT EXISTS "outcome" text NOT NULL DEFAULT 'success';
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN IF NOT EXISTS "severity" text NOT NULL DEFAULT 'info';
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_events_outcome_check') THEN
    ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_outcome_check"
      CHECK ("outcome" IN ('success', 'failure', 'denied'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_events_severity_check') THEN
    ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_severity_check"
      CHECK ("severity" IN ('info', 'warning', 'critical'));
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_events_team_action_created_idx"
  ON "audit_events" ("team_id", "action", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_events_team_actor_created_idx"
  ON "audit_events" ("team_id", "actor_id", "created_at");
