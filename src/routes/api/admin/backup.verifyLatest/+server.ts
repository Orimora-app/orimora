import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { getBackupStatus, verifyDumpReadable } from '#lib/server/services/backup.ts';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';
import { config } from '#lib/server/config.ts';
import { stat } from 'node:fs/promises';

/**
 * On-demand integrity check of the latest local DB dump — runs `pg_restore
 * --list` (reads the file's table of contents, touches no database, overwrites
 * nothing). Lets an admin confirm the newest backup is still restorable without
 * waiting for the next scheduled run. Capability-gated.
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	const status = await getBackupStatus();
	const rec = status.recentBackups.find((b) => b.type === 'db');
	if (!rec) return fail('No database backup available yet.', 404);

	const path = safeResolveInside(config.backup.path, rec.filename);
	if (!path) return fail('Backup path resolution failed', 500);
	try {
		await stat(path);
	} catch {
		return ok({
			ok: false,
			filename: rec.filename,
			message: 'Backup file is no longer on disk.',
		});
	}

	try {
		await verifyDumpReadable(path, config.backup.pgDumpTimeoutMs);
		return ok({
			ok: true,
			filename: rec.filename,
			message: 'Dump is readable and restorable.',
		});
	} catch (err) {
		const stderr = (err as { stderr?: string })?.stderr;
		return ok({
			ok: false,
			filename: rec.filename,
			message: (stderr || (err as Error).message || 'Verification failed').trim(),
		});
	}
};
