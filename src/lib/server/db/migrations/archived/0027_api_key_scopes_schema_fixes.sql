-- 1) API-Key Scopes: add jsonb column with default ["read","write"]
ALTER TABLE "api_keys" ADD COLUMN "scopes" jsonb DEFAULT '["read","write"]'::jsonb NOT NULL;
--> statement-breakpoint
-- 2) Fix pins.collection_id FK: was referencing documents(id), should reference collections(id)
ALTER TABLE "pins" DROP CONSTRAINT IF EXISTS "pins_collection_id_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "pins" ADD CONSTRAINT "pins_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- 3) Partial unique indexes on collection_permissions to prevent duplicate grants
CREATE UNIQUE INDEX IF NOT EXISTS "collection_perm_user_unique" ON "collection_permissions" ("collection_id", "user_id") WHERE "user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "collection_perm_group_unique" ON "collection_permissions" ("collection_id", "group_id") WHERE "group_id" IS NOT NULL;
--> statement-breakpoint
-- 4) Partial unique indexes on document_permissions to prevent duplicate grants
CREATE UNIQUE INDEX IF NOT EXISTS "document_perm_user_unique" ON "document_permissions" ("document_id", "user_id") WHERE "user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "document_perm_group_unique" ON "document_permissions" ("document_id", "group_id") WHERE "group_id" IS NOT NULL;
