-- F-05-016: migrate the remaining JSON-stored-as-text columns to real jsonb.
-- Every USING clause folds an invalid/legacy value (or NULL) via the PG16 IS JSON
-- predicate so the cast can never fail mid-migration. webhooks.events is NOT NULL
-- with a text default that must be dropped before the type change and re-added as
-- jsonb; the three nullable columns simply pass NULL through.

-- webhooks.events (NOT NULL, default '[]')
ALTER TABLE "webhooks" ALTER COLUMN "events" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "webhooks"
	ALTER COLUMN "events" SET DATA TYPE jsonb
	USING (CASE WHEN "events" IS JSON ARRAY THEN "events"::jsonb ELSE '[]'::jsonb END);
--> statement-breakpoint
ALTER TABLE "webhooks" ALTER COLUMN "events" SET DEFAULT '[]'::jsonb;
--> statement-breakpoint

-- webhook_deliveries.request_headers / response_headers (nullable JSON objects)
ALTER TABLE "webhook_deliveries"
	ALTER COLUMN "request_headers" SET DATA TYPE jsonb
	USING (CASE WHEN "request_headers" IS JSON THEN "request_headers"::jsonb ELSE NULL END);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries"
	ALTER COLUMN "response_headers" SET DATA TYPE jsonb
	USING (CASE WHEN "response_headers" IS JSON THEN "response_headers"::jsonb ELSE NULL END);
--> statement-breakpoint

-- webauthn_credentials.transports (nullable JSON array)
ALTER TABLE "webauthn_credentials"
	ALTER COLUMN "transports" SET DATA TYPE jsonb
	USING (CASE WHEN "transports" IS JSON ARRAY THEN "transports"::jsonb ELSE NULL END);
