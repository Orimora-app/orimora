-- Publishing Channels: three new tables + enums
-- Adds external content delivery infrastructure (Pull-API, Webhook, Git-Mirror channels).

CREATE TYPE "public"."publishing_channel_format" AS ENUM('markdown', 'json', 'html');--> statement-breakpoint
CREATE TYPE "public"."publishing_channel_scope_type" AS ENUM('folder', 'tags');--> statement-breakpoint
CREATE TYPE "public"."publishing_channel_transport_type" AS ENUM('pull', 'webhook', 'git-mirror');--> statement-breakpoint
CREATE TYPE "public"."publishing_delivery_status" AS ENUM('pending', 'success', 'failed', 'retrying');--> statement-breakpoint

CREATE TABLE "publishing_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_by_id" uuid,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"scope_type" "publishing_channel_scope_type" NOT NULL,
	"scope_data" jsonb NOT NULL,
	"format" "publishing_channel_format" DEFAULT 'markdown' NOT NULL,
	"frontmatter_map" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"transport_type" "publishing_channel_transport_type" NOT NULL,
	"transport_config_encrypted" text,
	"target_status" text,
	"target_container" text,
	"last_dispatched_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE "publishing_channel_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE "publishing_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"event" text NOT NULL,
	"document_id" uuid,
	"status" "publishing_delivery_status" DEFAULT 'pending' NOT NULL,
	"http_status" integer,
	"attempt" integer DEFAULT 1 NOT NULL,
	"duration_ms" integer,
	"error_message" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

ALTER TABLE "publishing_channels" ADD CONSTRAINT "publishing_channels_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_channels" ADD CONSTRAINT "publishing_channels_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_channel_tokens" ADD CONSTRAINT "publishing_channel_tokens_channel_id_publishing_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."publishing_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_deliveries" ADD CONSTRAINT "publishing_deliveries_channel_id_publishing_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."publishing_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

CREATE INDEX "publishing_channels_team_idx" ON "publishing_channels" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "publishing_channels_transport_idx" ON "publishing_channels" USING btree ("team_id","transport_type");--> statement-breakpoint
CREATE INDEX "publishing_channel_tokens_channel_idx" ON "publishing_channel_tokens" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "publishing_deliveries_channel_idx" ON "publishing_deliveries" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "publishing_deliveries_channel_status_idx" ON "publishing_deliveries" USING btree ("channel_id","status");--> statement-breakpoint
CREATE INDEX "publishing_deliveries_created_idx" ON "publishing_deliveries" USING btree ("created_at");
