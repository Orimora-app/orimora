import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { getBackupStatus } from '$lib/server/services/backup';
import { getBackupEncryptionStatus } from '$lib/server/services/backup-encryption';
import { getOffsiteStatus } from '$lib/server/services/backup-offsite';

export const GET: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	const [encryption, offsite] = await Promise.all([
		getBackupEncryptionStatus(event.locals.db),
		getOffsiteStatus(event.locals.db),
	]);
	const status = await getBackupStatus({
		encryptionConfigured: encryption.configured,
		offsiteConfigured: offsite.configured,
	});
	return ok({
		enabled: status.enabled,
		healthOk: status.healthOk,
		healthMessage: status.healthMessage,
		schedule: status.schedule,
		lastRun: status.lastRun,
		offsiteConfigured: status.offsiteConfigured,
		lastEgress: status.lastEgress,
		encryption,
		offsite,
		lastBackup: status.lastBackup
			? {
					filename: status.lastBackup.filename,
					type: status.lastBackup.type,
					sizeBytes: status.lastBackup.sizeBytes,
					createdAt: status.lastBackup.createdAt.toISOString(),
				}
			: null,
	});
};
