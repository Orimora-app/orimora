import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getStepUpFactors } from '#lib/server/auth/step-up.ts';
import type { ServiceActor } from '#lib/server/services/access-control.ts';
import { getDocumentOverrides } from '#lib/server/services/api-key-access.ts';
import { describeKeyCollectionAccess } from '#lib/server/services/api-key-management.ts';
import { listApiKeys } from '#lib/server/services/api-keys.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const actor: ServiceActor = {
		userId: locals.user.id,
		teamId: locals.user.teamId,
		isSystemAdmin: locals.user.isSystemAdmin ?? false,
		capabilities: locals.capabilities ?? new Set(),
	};

	const rawKeyId = url.searchParams.get('keyId');
	const keyId = rawKeyId && UUID_RE.test(rawKeyId) ? rawKeyId : null;

	// Folder-share tokens are scoped by their share, not on this page.
	const keys = (await listApiKeys(locals.db, actor.userId, actor.teamId)).filter(
		(key) => !key.isShareToken
	);
	const selectedKey = keys.find((key) => key.id === keyId) ?? null;

	const [collections, stepUpFactors, access, documentOverrides] = await Promise.all([
		// Only what the user may see: a key cannot be given more (api-key-grants.ts).
		listCollectionsVisibleTo(locals.db, actor),
		getStepUpFactors(locals.db, actor.userId),
		selectedKey
			? describeKeyCollectionAccess(locals.db, actor, selectedKey.id)
			: { grants: [], unavailableCount: 0 },
		selectedKey ? getDocumentOverrides(locals.db, selectedKey.id) : [],
	]);

	return {
		apiKeys: keys,
		collections: collections.map((c) => ({
			id: c.id,
			name: c.name,
			icon: c.icon,
			color: c.color,
		})),
		selectedKey: selectedKey
			? {
					id: selectedKey.id,
					name: selectedKey.name,
					restrictedMode: selectedKey.restrictedMode,
				}
			: null,
		collectionScopes: access.grants,
		unavailableGrantCount: access.unavailableCount,
		documentOverrides,
		stepUpFactors,
	};
};
