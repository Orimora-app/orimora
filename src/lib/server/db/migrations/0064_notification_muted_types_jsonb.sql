-- F-21-004: store notification_preferences.muted_types as real jsonb instead of a
-- JSON-stringified text column. The text default must be dropped before the type
-- change, then re-added as jsonb. The USING clause folds any non-array / invalid
-- value (e.g. a legacy empty string) to '[]' via the PG16 `IS JSON ARRAY` predicate
-- so the cast can never fail mid-migration.
ALTER TABLE "notification_preferences" ALTER COLUMN "muted_types" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "notification_preferences"
	ALTER COLUMN "muted_types" SET DATA TYPE jsonb
	USING (CASE WHEN "muted_types" IS JSON ARRAY THEN "muted_types"::jsonb ELSE '[]'::jsonb END);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ALTER COLUMN "muted_types" SET DEFAULT '[]'::jsonb;
