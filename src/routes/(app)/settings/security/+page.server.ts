import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { listUserPasskeys } from '#lib/server/services/webauthn.ts';
import { isMfaEnabled, countUnusedBackupCodes } from '#lib/server/services/mfa.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(303, '/login');
	if (!locals.user.teamId) redirect(303, '/onboarding');

	const passkeys = await listUserPasskeys(locals.db, locals.user.id);
	const mfaEnabled = await isMfaEnabled(locals.db, locals.user.id);

	return {
		passkeys: passkeys.map((p) => ({
			id: p.id,
			name: p.name,
			createdAt: p.createdAt.toISOString(),
			lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
			foreignRpId: p.foreignRpId,
		})),
		mfa: {
			enabled: mfaEnabled,
			backupCodesRemaining: mfaEnabled
				? await countUnusedBackupCodes(locals.db, locals.user.id)
				: 0,
		},
	};
};
