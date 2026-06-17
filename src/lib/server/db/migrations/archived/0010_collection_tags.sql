CREATE TABLE IF NOT EXISTS "collection_tags" (
	"collection_id" uuid NOT NULL REFERENCES "collections"("id") ON DELETE CASCADE,
	"tag_id" uuid NOT NULL REFERENCES "tags"("id") ON DELETE CASCADE,
	CONSTRAINT "collection_tags_pkey" PRIMARY KEY ("collection_id", "tag_id")
);
