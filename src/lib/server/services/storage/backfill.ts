import { logger } from '#lib/server/logger.ts';
import type { StorageAdapter } from './types';

const EXT_CONTENT_TYPE: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.svg': 'image/svg+xml',
};

/** Best-effort content type for a key, from its extension (S3 stores it as metadata). */
function contentTypeFor(key: string): string {
	const dot = key.lastIndexOf('.');
	const ext = dot >= 0 ? key.slice(dot).toLowerCase() : '';
	return EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream';
}

export interface BackfillReport {
	total: number;
	copied: number;
	skipped: number;
	failed: number;
	bytes: number;
}

/**
 * Copies every object from `source` into `dest`, used to migrate local uploads
 * into an S3 bucket BEFORE flipping `STORAGE_DRIVER` to `s3` (a flip without
 * this leaves existing files unreachable). Properties:
 *
 *   - **Idempotent** — keys already present in `dest` are skipped, so it is safe
 *     to re-run (e.g. to catch uploads added since the last run).
 *   - **Verified** — each upload is confirmed with `dest.exists`; a missing
 *     object counts as a failure rather than silently passing.
 *   - **Non-destructive** — `source` is only read; nothing is deleted. Rollback
 *     is just leaving `STORAGE_DRIVER=local` (the local files are untouched).
 *
 * `dryRun` reports what WOULD copy without writing anything.
 */
export async function backfillStorage(
	source: StorageAdapter,
	dest: StorageAdapter,
	opts?: { dryRun?: boolean; onProgress?: (done: number, total: number, key: string) => void }
): Promise<BackfillReport> {
	const keys = await source.list('');
	const report: BackfillReport = {
		total: keys.length,
		copied: 0,
		skipped: 0,
		failed: 0,
		bytes: 0,
	};

	let done = 0;
	for (const key of keys) {
		done++;
		if (await dest.exists(key)) {
			report.skipped++;
			opts?.onProgress?.(done, keys.length, key);
			continue;
		}
		if (opts?.dryRun) {
			report.copied++;
			opts?.onProgress?.(done, keys.length, key);
			continue;
		}
		try {
			const data = await source.get(key);
			await dest.put(key, data, { contentType: contentTypeFor(key) });
			if (!(await dest.exists(key))) {
				report.failed++;
				logger.warn('backfill: upload could not be verified', { key });
			} else {
				report.copied++;
				report.bytes += data.length;
			}
		} catch (err) {
			report.failed++;
			logger.warn('backfill: copy failed', {
				key,
				error: err instanceof Error ? err.message : String(err),
			});
		}
		opts?.onProgress?.(done, keys.length, key);
	}

	return report;
}
