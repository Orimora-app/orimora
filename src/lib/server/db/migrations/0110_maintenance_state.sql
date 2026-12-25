-- Maintenance state per document, stage 1 (design
-- audit/2026-12-24-pflegezyklus-kaizen-design.md, "Stufe 1").
--
-- 1. `verified_at`: when the body was last confirmed as still correct, either
--    by an explicit review or by a content change of the responsible person.
--    Existing documents start with their last change (decision E2): otherwise
--    everything would be stale on day one.
ALTER TABLE "documents" ADD COLUMN "verified_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "documents" SET "verified_at" = "updated_at";
--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "verified_at" SET DEFAULT now();
--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "verified_at" SET NOT NULL;
--> statement-breakpoint
-- Without the maintenance cycle the creator is responsible: the score of a
-- person reads their own documents.
CREATE INDEX "documents_team_created_by_idx" ON "documents" USING btree ("team_id","created_by_id");
--> statement-breakpoint
-- 2. Explicit reviews ("still correct"). Append-only. `content_hash` says which
--    body was confirmed; `at_seq` is set only when the document has a history.
--    The reviewer is removed on account deletion, the review stays.
CREATE TABLE "document_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"reviewer_user_id" uuid,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"at_seq" bigint,
	"content_hash" text NOT NULL,
	"body_version" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_reviews" ADD CONSTRAINT "document_reviews_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_reviews" ADD CONSTRAINT "document_reviews_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_reviews" ADD CONSTRAINT "document_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "document_reviews_document_reviewed_idx" ON "document_reviews" USING btree ("document_id","reviewed_at");
--> statement-breakpoint
CREATE INDEX "document_reviews_reviewer_idx" ON "document_reviews" USING btree ("reviewer_user_id");
--> statement-breakpoint
-- 3. The team's horizon: after how many days a confirmation counts as outdated
--    (decision E2: 180 by default, 30 to 730).
ALTER TABLE "teams" ADD COLUMN "maintenance_horizon_days" integer DEFAULT 180 NOT NULL;
--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_maintenance_horizon_days_range" CHECK ("maintenance_horizon_days" BETWEEN 30 AND 730);
--> statement-breakpoint
-- 4. Collections whose documents are not rated ("without maintenance").
ALTER TABLE "collections" ADD COLUMN "maintenance_exempt" boolean DEFAULT false NOT NULL;
