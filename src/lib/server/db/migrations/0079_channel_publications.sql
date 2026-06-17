CREATE TYPE "public"."channel_publication_status" AS ENUM('active', 'failed', 'withdrawn');--> statement-breakpoint
CREATE TABLE "channel_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_revision_id" uuid,
	"published_by" uuid,
	"external_ref" text,
	"status" "channel_publication_status" DEFAULT 'active' NOT NULL,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "channel_publications" ADD CONSTRAINT "channel_publications_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."publishing_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_publications" ADD CONSTRAINT "channel_publications_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_publications" ADD CONSTRAINT "channel_publications_revision_id_fk" FOREIGN KEY ("published_revision_id") REFERENCES "public"."document_revisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_publications" ADD CONSTRAINT "channel_publications_published_by_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_publications_channel_document_uq" ON "channel_publications" USING btree ("channel_id","document_id");--> statement-breakpoint
CREATE INDEX "channel_publications_document_idx" ON "channel_publications" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "channel_publications_channel_idx" ON "channel_publications" USING btree ("channel_id");
