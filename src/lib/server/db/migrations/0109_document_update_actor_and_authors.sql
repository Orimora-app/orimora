-- Who made a body change, beyond the user (design
-- audit/2026-12-24-pflegezyklus-kaizen-design.md, S0-3 and S0-4).
--
-- 1. The credential that acted: a session, an API key or an OAuth client. Two
--    agents of one user were indistinguishable in the history. `actor_ref` has
--    no foreign key on purpose: the entry outlives a revoked key or client.
--    Existing rows keep NULL, their credential was never recorded.
CREATE TYPE "public"."document_update_actor_kind" AS ENUM('session', 'api_key', 'oauth');
--> statement-breakpoint
ALTER TABLE "document_updates" ADD COLUMN "actor_kind" "document_update_actor_kind";
--> statement-breakpoint
ALTER TABLE "document_updates" ADD COLUMN "actor_ref" text;
--> statement-breakpoint
-- 2. Everyone whose changes an entry holds. The editor stores one delta per
--    save window; `author_user_id` names only the last person who typed in it.
CREATE TABLE "document_update_authors" (
	"update_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "document_update_authors_update_id_user_id_pk" PRIMARY KEY("update_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "document_update_authors" ADD CONSTRAINT "document_update_authors_update_id_document_updates_id_fk" FOREIGN KEY ("update_id") REFERENCES "public"."document_updates"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "document_update_authors" ADD CONSTRAINT "document_update_authors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "document_update_authors_user_idx" ON "document_update_authors" USING btree ("user_id");
