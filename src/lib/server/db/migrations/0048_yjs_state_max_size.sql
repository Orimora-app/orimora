-- Yjs state max-size guard (F-07-004).
--
-- Closes a Storage-DoS vector in the realtime collab pipeline. Pre-fix
-- `Database.store` in `hocuspocus.ts` persisted any update buffer the
-- ws client sent into `yjs_documents.state` without size validation;
-- Postgres bytea silently allows up to 1 GB per row, and the server
-- materialises the full state into RAM on every Database.fetch (Buffer
-- copy → Y.applyUpdate). A handful of inflated docs would push backups,
-- DB disk, and the Hocuspocus process RSS to dangerous levels (paket-07
-- estimated 5 GB RSS at 100 MB × 50 connected users).
--
-- The application now enforces an 8 MB ceiling at the service layer
-- (config `collabMaxYjsStateBytes`, env COLLAB_MAX_YJS_STATE_BYTES). This
-- migration adds a database-level CHECK constraint as the second
-- defence — even a buggy worker, manual psql write, or future codepath
-- that bypasses Database.store cannot land an oversized blob.
--
-- 8 MB chosen empirically: typical Y.applyUpdate state for a ~50-page
-- document with concurrent editing histories sits well below 1 MB; the
-- ceiling leaves >8x headroom for power users while still keeping a
-- thousand documents under 8 GB of state storage.
--
-- Operator override: bumping the limit means changing BOTH the config
-- default AND running a follow-up migration that DROPs and re-creates
-- this constraint. Documented in the migrations README. The constraint
-- name is stable so the follow-up is mechanical.
--
-- IF NOT EXISTS guard via DO-block keeps the migration safely
-- re-runnable (Postgres has no `IF NOT EXISTS` on ADD CONSTRAINT).

DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'yjs_documents_state_max_size'
	) THEN
		ALTER TABLE "yjs_documents"
			ADD CONSTRAINT "yjs_documents_state_max_size"
			CHECK (octet_length("state") <= 8388608);
	END IF;
END $$;
