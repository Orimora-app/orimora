import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getBackupStatus } from '$lib/server/services/backup';
import { getBackupEncryptionStatus } from '$lib/server/services/backup-encryption';
import { getOffsiteStatus } from '$lib/server/services/backup-offsite';
import { getUploadsBackupMode } from '$lib/server/services/backup-uploads-mode';
import { isS3Storage } from '$lib/server/config';
import { can } from '$lib/server/policies';
import { capabilityUserFromLocals } from '$lib/server/api-helpers';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.backup')) redirect(303, '/settings');

	const [encryption, offsite, uploadsBackupMode] = await Promise.all([
		getBackupEncryptionStatus(locals.db),
		getOffsiteStatus(locals.db),
		getUploadsBackupMode(locals.db),
	]);
	const status = await getBackupStatus({
		encryptionConfigured: encryption.configured,
		offsiteConfigured: offsite.configured,
	});
	return {
		encryption,
		offsite,
		storageIsS3: isS3Storage(),
		uploadsBackupMode,
		backupStatus: {
			...status,
			lastBackup: status.lastBackup
				? { ...status.lastBackup, createdAt: status.lastBackup.createdAt.toISOString() }
				: null,
			recentBackups: status.recentBackups.map((b) => ({
				...b,
				createdAt: b.createdAt.toISOString(),
			})),
		},
	};
};
