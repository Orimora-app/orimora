-- Phase: Collection Permissions
-- Adds is_restricted flag to collections.
-- When true, only users/groups with an explicit collection_permissions row can access it.
-- The collection_permissions table already exists (created in the initial schema).

ALTER TABLE "collections"
  ADD COLUMN IF NOT EXISTS "is_restricted" boolean NOT NULL DEFAULT false;
