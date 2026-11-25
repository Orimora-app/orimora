import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, fail, parseQuery } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { getBackupStatus } from '#lib/server/services/backup.ts';
import { getBackupPublicKey, encryptFileToAge } from '#lib/server/services/backup-encryption.ts';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const QuerySchema = z.object({ artifact: z.enum(['db', 'uploads']).default('db') });

/**
 * DR-4 (Laien-Fallback): download the latest verified backup artifact, encrypted
 * on the fly with age to the configured public key. Refuses if encryption isn't
 * set up — never streams plaintext PII off the host. Capability-gated + audited.
 */
export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	const { artifact } = parseQuery(event, QuerySchema);

	const publicKey = await getBackupPublicKey(event.locals.db);
	if (!publicKey) {
		return fail(
			'Set up backup encryption before downloading — plaintext export is not allowed.',
			400
		);
	}

	const status = await getBackupStatus();
	const rec = status.recentBackups.find((b) => b.type === artifact);
	if (!rec) return fail('No backup available for that artifact yet.', 404);

	const srcPath = safeResolveInside(config.backup.path, rec.filename);
	if (!srcPath) return fail('Backup path resolution failed', 500);
	try {
		await stat(srcPath); // rotated away?
	} catch {
		return fail('Backup file is no longer on disk (rotated out).', 404);
	}

	const tmpDest = join(tmpdir(), `${rec.filename}.${randomUUID()}.age`);
	try {
		await encryptFileToAge(srcPath, publicKey, tmpDest);
		const buf = await readFile(tmpDest);

		await logAuditEvent(event.locals.db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'settings.backup.download',
			resourceType: 'backup',
			metadata: { artifact, filename: rec.filename, sizeBytes: buf.length, encrypted: true },
			ipAddress: event.getClientAddress?.(),
		});

		return new Response(new Uint8Array(buf), {
			headers: {
				'Content-Type': 'application/octet-stream',
				'Content-Disposition': `attachment; filename="${rec.filename}.age"`,
				'Cache-Control': 'no-store',
			},
		});
	} catch (err) {
		// H-1: reading/encrypting the backup artifact from disk failed — escalate so
		// a storage fault is visible to ops, not just logged.
		logger.error('Backup download failed', {
			error: err instanceof Error ? err.message : String(err),
		});
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'admin.backup.download',
			tags: { subsystem: 'storage' },
		});
		return fail('Failed to prepare backup download', 500);
	} finally {
		await rm(tmpDest, { force: true }).catch(() => {});
	}
};
