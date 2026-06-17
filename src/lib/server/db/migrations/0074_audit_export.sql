-- E3.2: Audit SIEM export. A monotonic `seq` drives a cursor-based exporter
-- (audit_events.id is a random uuid, unusable for ordering). Existing rows are
-- backfilled in physical (≈ insertion) order; new inserts auto-increment.
ALTER TABLE "audit_events" ADD COLUMN IF NOT EXISTS "seq" bigserial;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_events_seq_idx" ON "audit_events" ("seq");
--> statement-breakpoint
-- Per-stream high-water mark. One row ('default') in v1; keyed for future per-sink streams.
CREATE TABLE IF NOT EXISTS "audit_export_cursor" (
  "stream"     text PRIMARY KEY,
  "last_seq"   bigint NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
