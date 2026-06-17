-- "Senden an" (Mechanik B, backlog/design-send-to.md): document-based push to
-- scopeless endpoints (general webhook / n8n). Independent of publishing-channels
-- (the replacement must not depend on what it replaces).
--
-- push_endpoints: a configured destination (label + url + encrypted HMAC secret),
-- WITHOUT scope. Auto-pause via enabled + last_error_* (failure-window analysis on
-- push_deliveries, same pattern as webhooks).
CREATE TABLE "push_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL REFERENCES "teams" ("id") ON DELETE cascade,
	"created_by_id" uuid REFERENCES "users" ("id") ON DELETE set null,
	"label" text NOT NULL,
	"url" text NOT NULL,
	-- AES-256-GCM ciphertext (hex(iv):hex(authTag):hex(ciphertext)), key
	-- PUBLISHING_ENCRYPTION_KEY. Never stored/returned/logged in plaintext.
	"secret_encrypted" text,
	"enabled" boolean NOT NULL DEFAULT true,
	"last_dispatched_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_endpoints_team_label_uq" UNIQUE ("team_id", "label")
);

-- Document-level "auto-on-publish" opt-in: a (document, endpoint) pair that fires
-- on every document.published event for that document.
CREATE TABLE "push_auto_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL REFERENCES "teams" ("id") ON DELETE cascade,
	"document_id" uuid NOT NULL REFERENCES "documents" ("id") ON DELETE cascade,
	"endpoint_id" uuid NOT NULL REFERENCES "push_endpoints" ("id") ON DELETE cascade,
	"created_by_id" uuid REFERENCES "users" ("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_auto_sends_document_endpoint_uq" UNIQUE ("document_id", "endpoint_id")
);

-- Delivery history + auto-pause analysis window. team_id denormalised (mandant)
-- like webhook_deliveries. document_id SET NULL on doc delete (preserve history).
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid REFERENCES "push_endpoints" ("id") ON DELETE cascade,
	"document_id" uuid REFERENCES "documents" ("id") ON DELETE set null,
	"team_id" uuid NOT NULL REFERENCES "teams" ("id") ON DELETE cascade,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"attempt" integer NOT NULL DEFAULT 1,
	"duration_ms" integer,
	"error_message" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX "push_endpoints_team_idx" ON "push_endpoints" ("team_id");
CREATE INDEX "push_auto_sends_team_idx" ON "push_auto_sends" ("team_id");
CREATE INDEX "push_auto_sends_document_idx" ON "push_auto_sends" ("document_id");
CREATE INDEX "push_auto_sends_endpoint_idx" ON "push_auto_sends" ("endpoint_id");
CREATE INDEX "push_deliveries_endpoint_idx" ON "push_deliveries" ("endpoint_id");
CREATE INDEX "push_deliveries_team_idx" ON "push_deliveries" ("team_id");
-- Auto-pause reads recent rows per endpoint by time → composite (endpoint, created_at).
CREATE INDEX "push_deliveries_endpoint_created_idx" ON "push_deliveries" ("endpoint_id", "created_at");
