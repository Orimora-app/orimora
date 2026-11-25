import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, fail, parseQuery } from '#lib/server/api-helpers.ts';
import { apiKeys } from '#lib/server/db/schema/index.ts';
import { getCollectionScopes, getDocumentOverrides } from '#lib/server/services/api-key-access.ts';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';

const querySchema = z.object({ keyId: z.string().uuid() });

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const { keyId } = parseQuery(event, querySchema);

	const [key] = await event.locals.db
		.select({ id: apiKeys.id, restrictedMode: apiKeys.restrictedMode })
		.from(apiKeys)
		.where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, user.id)))
		.limit(1);

	if (!key) return fail('API key not found', 404);

	const [collectionScopes, documentOverrides] = await Promise.all([
		getCollectionScopes(event.locals.db, keyId),
		getDocumentOverrides(event.locals.db, keyId),
	]);

	return ok({ restrictedMode: key.restrictedMode, collectionScopes, documentOverrides });
};
