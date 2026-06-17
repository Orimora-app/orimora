ALTER TABLE teams ADD COLUMN IF NOT EXISTS default_collection_id uuid;

ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$ BEGIN
 ALTER TABLE teams ADD CONSTRAINT teams_default_collection_id_collections_id_fk
   FOREIGN KEY (default_collection_id) REFERENCES collections(id) ON DELETE SET NULL;
EXCEPTION
 WHEN duplicate_object THEN NULL;
END $$;
