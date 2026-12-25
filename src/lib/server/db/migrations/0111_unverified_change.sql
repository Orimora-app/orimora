-- Maintenance state, stage 1: when a document's text was first changed after
-- its last verification by a change that did not verify it (someone else, or
-- an API key or agent). Cleared with every verification. The document shows
-- "changed since the last confirmation" from it. No backfill: nothing is known
-- about earlier changes.
ALTER TABLE "documents" ADD COLUMN "unverified_change_at" timestamp with time zone;
