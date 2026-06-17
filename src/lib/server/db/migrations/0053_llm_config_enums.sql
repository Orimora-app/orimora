-- F-05-012: convert team_llm_configs.provider + kind from text to pgEnum.
--
-- Pre-fix both columns were `text` with TypeScript-only `$type<AiProvider>()`
-- and `$type<LlmConfigKind>()` casts. A direct SQL INSERT could put any string
-- in the column (e.g. "openai-test", "openi", "gpt"); the runtime would then
-- fail on `as AiProvider` cast or — worse — silently dispatch to the wrong
-- provider client.
--
-- Pattern-consistent with publishing_channels.* enums + users.user_role +
-- api_key_access_level — DB-level type safety is the project standard.
--
-- Adding a new provider value in future requires a separate migration:
--   ALTER TYPE ai_provider ADD VALUE 'mistral';
-- This is the documented trade-off (vs. text columns which accept anything).

-- Create the enum types. Use IF NOT EXISTS for safe re-runs.
DO $$ BEGIN
    CREATE TYPE "ai_provider" AS ENUM (
        'openai',
        'anthropic',
        'google',
        'openrouter',
        'ollama',
        'custom',
        'replicate'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "llm_config_kind" AS ENUM ('text', 'image');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Drop the default before the type cast — Postgres rejects altering a column
-- type when the existing default expression cannot be cast to the new type
-- ("default for column 'kind' cannot be cast automatically").
ALTER TABLE "team_llm_configs" ALTER COLUMN "kind" DROP DEFAULT;

-- Drop the legacy text-CHECK constraint added in migration 0042 — the enum
-- type subsumes it (DB now rejects invalid values at the type level instead
-- of at the constraint level). Without this drop, the type cast fails with
-- "operator does not exist: llm_config_kind = text".
ALTER TABLE "team_llm_configs" DROP CONSTRAINT IF EXISTS "team_llm_configs_kind_check";

-- Cast the columns. `USING (column::enum_type)` rejects values not in the enum.
-- If any pre-existing row has an invalid provider/kind value, this migration
-- will fail loudly — that is the desired behaviour (data corruption visible
-- at migration time, not silent post-deploy).
ALTER TABLE "team_llm_configs"
    ALTER COLUMN "provider" TYPE "ai_provider" USING ("provider"::"ai_provider");

ALTER TABLE "team_llm_configs"
    ALTER COLUMN "kind" TYPE "llm_config_kind" USING ("kind"::"llm_config_kind");

-- Re-apply the default after the type cast — now cast-safe because the literal
-- 'text' is a valid llm_config_kind member.
ALTER TABLE "team_llm_configs" ALTER COLUMN "kind" SET DEFAULT 'text';
