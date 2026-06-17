ALTER TABLE "collections"
  ADD COLUMN IF NOT EXISTS "sort_order" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
