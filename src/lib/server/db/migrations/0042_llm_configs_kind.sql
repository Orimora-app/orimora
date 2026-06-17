-- Phase: AI Image Generation — multi-provider support
--
-- Adds a `kind` discriminator to team_llm_configs so the same table can hold
-- both text-LLM configs (chat completions) and image-generation configs
-- (OpenAI gpt-image-2, Replicate seedream-4, etc.).
--
-- All existing rows are text configs by definition (the table only held LLMs
-- before), so the default ensures zero-downtime migration without breaking
-- existing chat configs.

ALTER TABLE "team_llm_configs"
  ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'text';

-- Soft validation. We intentionally use a CHECK constraint instead of an enum
-- type to avoid the migration churn that comes with adding new variants later.
ALTER TABLE "team_llm_configs"
  ADD CONSTRAINT "team_llm_configs_kind_check"
  CHECK ("kind" IN ('text', 'image'));

-- Helpful index for the common query "list all image configs for a team".
CREATE INDEX IF NOT EXISTS "team_llm_configs_team_kind_idx"
  ON "team_llm_configs" ("team_id", "kind");
