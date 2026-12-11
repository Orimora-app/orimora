import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { listApiKeys } from '#lib/server/services/api-keys.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';
import { apiKeys } from '#lib/server/db/schema/index.ts';
import { eq, and, isNull } from 'drizzle-orm';
import { getCollectionScopes, getDocumentOverrides } from '#lib/server/services/api-key-access.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
	const rawKeyId = url.searchParams.get('keyId');
	const keyId = rawKeyId && UUID_RE.test(rawKeyId) ? rawKeyId : null;
	const keys = await listApiKeys(locals.db, locals.user.id, locals.user.teamId);
	// Only what the user may see: a key cannot be given more (api-key-grants.ts).
	const collections = await listCollectionsVisibleTo(locals.db, {
		userId: locals.user.id,
		teamId: locals.user.teamId,
		isSystemAdmin: locals.user.isSystemAdmin ?? false,
	});

	let selectedKey: {
		id: string;
		name: string;
		restrictedMode: boolean;
	} | null = null;
	let collectionScopes: Array<{ collectionId: string; access: string }> = [];
	let documentOverrides: Array<{ documentId: string; access: string }> = [];

	if (keyId) {
		const [row] = await locals.db
			.select({
				id: apiKeys.id,
				name: apiKeys.name,
				restrictedMode: apiKeys.restrictedMode,
			})
			.from(apiKeys)
			.where(
				and(
					eq(apiKeys.id, keyId),
					eq(apiKeys.userId, locals.user.id),
					isNull(apiKeys.revokedAt)
				)
			)
			.limit(1);

		if (row) {
			selectedKey = row;
			[collectionScopes, documentOverrides] = await Promise.all([
				getCollectionScopes(locals.db, keyId),
				getDocumentOverrides(locals.db, keyId),
			]);
		}
	}

	return {
		apiKeys: keys,
		collections: collections.map((c) => ({
			id: c.id,
			name: c.name,
			icon: c.icon,
			color: c.color,
		})),
		selectedKey,
		collectionScopes,
		documentOverrides,
	};
};
