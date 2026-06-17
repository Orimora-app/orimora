CREATE TYPE "public"."api_key_access_level" AS ENUM('none', 'read', 'read_write');--> statement-breakpoint
CREATE TABLE "webauthn_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" integer DEFAULT 0 NOT NULL,
	"algorithm" integer DEFAULT -7 NOT NULL,
	"transports" text,
	"discoverable" boolean DEFAULT false NOT NULL,
	"name" text DEFAULT 'Passkey' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "webauthn_credentials_credential_id_unique" UNIQUE("credential_id")
);
--> statement-breakpoint
ALTER TABLE "api_key_collection_scopes" ALTER COLUMN "access" SET DEFAULT 'read'::"public"."api_key_access_level";--> statement-breakpoint
ALTER TABLE "api_key_collection_scopes" ALTER COLUMN "access" SET DATA TYPE "public"."api_key_access_level" USING "access"::"public"."api_key_access_level";--> statement-breakpoint
ALTER TABLE "api_key_document_overrides" ALTER COLUMN "access" SET DEFAULT 'read'::"public"."api_key_access_level";--> statement-breakpoint
ALTER TABLE "api_key_document_overrides" ALTER COLUMN "access" SET DATA TYPE "public"."api_key_access_level" USING "access"::"public"."api_key_access_level";--> statement-breakpoint
ALTER TABLE "webauthn_credentials" ADD CONSTRAINT "webauthn_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webauthn_credentials_user_id_idx" ON "webauthn_credentials" USING btree ("user_id");