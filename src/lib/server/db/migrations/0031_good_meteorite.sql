CREATE TABLE "api_key_collection_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"access" text DEFAULT 'read' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_key_document_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"access" text DEFAULT 'read' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_llm_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"label" text NOT NULL,
	"provider" text NOT NULL,
	"base_url" text,
	"model" text NOT NULL,
	"encrypted_api_key" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pins" DROP CONSTRAINT "pins_collection_id_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_email" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_change_token" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_change_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "scopes" jsonb DEFAULT '["read","write"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "restricted_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key_collection_scopes" ADD CONSTRAINT "api_key_collection_scopes_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_collection_scopes" ADD CONSTRAINT "api_key_collection_scopes_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_document_overrides" ADD CONSTRAINT "api_key_document_overrides_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_document_overrides" ADD CONSTRAINT "api_key_document_overrides_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_llm_configs" ADD CONSTRAINT "team_llm_configs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "akcs_key_collection" ON "api_key_collection_scopes" USING btree ("api_key_id","collection_id");--> statement-breakpoint
CREATE INDEX "akcs_key_idx" ON "api_key_collection_scopes" USING btree ("api_key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "akdo_key_doc" ON "api_key_document_overrides" USING btree ("api_key_id","document_id");--> statement-breakpoint
CREATE INDEX "akdo_key_idx" ON "api_key_document_overrides" USING btree ("api_key_id");--> statement-breakpoint
ALTER TABLE "pins" ADD CONSTRAINT "pins_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_perm_user_unique" ON "collection_permissions" USING btree ("collection_id","user_id") WHERE "collection_permissions"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_perm_group_unique" ON "collection_permissions" USING btree ("collection_id","group_id") WHERE "collection_permissions"."group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "document_perm_user_unique" ON "document_permissions" USING btree ("document_id","user_id") WHERE "document_permissions"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "document_perm_group_unique" ON "document_permissions" USING btree ("document_id","group_id") WHERE "document_permissions"."group_id" is not null;