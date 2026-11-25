import type { DbOrTx } from '#lib/server/db/index.ts';
import { getAppSetting, setAppSetting } from './app-settings';

export const UPLOADS_BACKUP_MODES = ['provider', 'replicate'] as const;
export type UploadsBackupMode = (typeof UPLOADS_BACKUP_MODES)[number];

const KEY = 'uploads_backup_mode';

/**
 * How uploaded files are backed up when `STORAGE_DRIVER=s3` (system-admin
 * setting in the backup admin UI; instance-wide, stored in `app_settings`):
 *
 *   - `provider` (default) — the operator relies on the bucket's own versioning
 *     / replication; Orimora does NOT archive the bucket. `runUploadsBackup`
 *     skips with a clear log instead of writing an empty/misleading artifact
 *     (A3-H-23).
 *   - `replicate` — Orimora downloads the whole bucket on each backup run into
 *     the uploads archive, so the existing age-encryption + off-site pipeline
 *     covers it too. Heavier: per-run full-bucket egress — best for small
 *     buckets, or operators who want a copy OUTSIDE the S3 provider.
 *
 * Irrelevant for the local driver, where uploads are always archived from disk.
 */
export async function getUploadsBackupMode(db: DbOrTx): Promise<UploadsBackupMode> {
	const v = await getAppSetting<string>(db, KEY);
	return v === 'replicate' ? 'replicate' : 'provider';
}

export async function setUploadsBackupMode(db: DbOrTx, mode: UploadsBackupMode): Promise<void> {
	await setAppSetting(db, KEY, mode);
}
