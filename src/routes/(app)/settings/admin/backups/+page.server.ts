import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getBackupStatus } from '#lib/server/services/backup.ts';
import { getBackupEncryptionStatus } from '#lib/server/services/backup-encryption.ts';
import { getOffsiteStatus } from '#lib/server/services/backup-offsite.ts';
import { getUploadsBackupMode } from '#lib/server/services/backup-uploads-mode.ts';
import { isS3Storage } from '#lib/server/config.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';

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
