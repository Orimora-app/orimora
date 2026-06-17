CREATE INDEX IF NOT EXISTS "documents_team_updated_idx" ON "documents" USING btree ("team_id","updated_at");
