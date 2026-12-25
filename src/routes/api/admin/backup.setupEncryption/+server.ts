import { requireStepUp } from '#lib/server/auth/step-up.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import {
	generateAgeKeypair,
	setBackupPublicKey,
	getBackupEncryptionStatus,
} from '#lib/server/services/backup-encryption.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * DR-8: generate the backup-encryption keypair. The PRIVATE key is returned to
 * the operator EXACTLY ONCE as a recovery code and never persisted server-side;
 * only the public key is stored. Re-running when already configured requires
 * `{ rotate: true }` — rotating the key makes existing off-site backups (encrypted
 * to the old key) unreadable, so it must be deliberate.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}
	// BK-M-1: whoever replaces the key is handed the new private key, and every
	// later off-site backup is unreadable for the holder of the old recovery
	// code. A hijacked admin session must re-verify a factor first.
	await requireStepUp(event);

	const body = (await event.request.json().catch(() => ({}))) as { rotate?: boolean };
	const status = await getBackupEncryptionStatus(event.locals.db);
	if (status.configured && body.rotate !== true) {
		return fail(
			'Backup encryption is already configured. Pass { rotate: true } to replace the key — existing off-site backups encrypted to the old key will become unreadable.',
			409
		);
	}

	try {
		const { publicKey, privateKey } = await generateAgeKeypair();
		const rec = await setBackupPublicKey(event.locals.db, publicKey);

		// Audit the configuration event — NEVER the private key, only its fingerprint.
		await auditBestEffort(event.locals.db, {
			teamId: user.teamId,
			actorId: user.id,
			action: status.configured
				? 'settings.backup.encryption_rotate'
				: 'settings.backup.encryption_setup',
			resourceType: 'backup_encryption',
			metadata: { fingerprint: rec.fingerprint },
		});

		// The private key is shown ONCE — the client must surface it as a recovery
		// code with a "store it off-host" warning and never round-trip it back.
		return ok({
			privateKey,
			publicKey,
			fingerprint: rec.fingerprint,
			configuredAt: rec.configuredAt,
		});
	} catch (err) {
		logger.error('Backup encryption setup failed', {
			error: err instanceof Error ? err.message : String(err),
		});
		return fail('Failed to generate encryption key', 500);
	}
};
