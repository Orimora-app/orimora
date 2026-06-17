-- Phase A.1: Groups-as-Roles schema migration
-- Adds: users.is_system_admin, groups.is_system/description/color,
--       group_capabilities table, tag_permissions table.
--
-- Data migration (creating system groups, mapping old user roles) is handled
-- by the idempotent bootstrap at app startup (bootstrapSystemGroups.ts).

-- ── Users ────────────────────────────────────────────────────────────────────

ALTER TABLE "users"
  ADD COLUMN "is_system_admin" boolean NOT NULL DEFAULT false;

-- Migrate existing admins to the new flag immediately so no one loses access
-- before the TypeScript bootstrap runs.
UPDATE "users" SET "is_system_admin" = true WHERE "role" = 'admin';

-- ── Groups ───────────────────────────────────────────────────────────────────

ALTER TABLE "groups"
  ADD COLUMN "is_system"    boolean NOT NULL DEFAULT false,
  ADD COLUMN "description"  text,
  ADD COLUMN "color"        text;

-- ── group_capabilities ───────────────────────────────────────────────────────

CREATE TABLE "group_capabilities" (
  "group_id"   uuid NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
  "capability" text NOT NULL,
  PRIMARY KEY ("group_id", "capability")
);

CREATE INDEX "group_capabilities_group_idx" ON "group_capabilities" ("group_id");

-- ── tag_permissions ──────────────────────────────────────────────────────────

CREATE TABLE "tag_permissions" (
  "id"         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  "tag_id"     uuid        NOT NULL REFERENCES "tags"("id")   ON DELETE CASCADE,
  "team_id"    uuid        NOT NULL REFERENCES "teams"("id")  ON DELETE CASCADE,
  "user_id"    uuid                 REFERENCES "users"("id")  ON DELETE CASCADE,
  "group_id"   uuid                 REFERENCES "groups"("id") ON DELETE CASCADE,
  "permission" "permission_level"   NOT NULL DEFAULT 'read_write',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "tag_perm_target_chk" CHECK (
    ("user_id"  IS NOT NULL AND "group_id" IS NULL) OR
    ("user_id"  IS NULL     AND "group_id" IS NOT NULL)
  )
);

CREATE INDEX        "tag_perm_tag_idx"    ON "tag_permissions" ("tag_id");
CREATE INDEX        "tag_perm_user_idx"   ON "tag_permissions" ("user_id");
CREATE INDEX        "tag_perm_group_idx"  ON "tag_permissions" ("group_id");
CREATE UNIQUE INDEX "tag_perm_user_unique"  ON "tag_permissions" ("tag_id", "user_id")  WHERE "user_id"  IS NOT NULL;
CREATE UNIQUE INDEX "tag_perm_group_unique" ON "tag_permissions" ("tag_id", "group_id") WHERE "group_id" IS NOT NULL;
