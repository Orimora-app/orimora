import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { answerKeyChange, requireKeyManagementContext } from '#lib/server/api-key-http.ts';
import { API_KEY_ACCESS_LEVELS } from '#lib/server/db/schema/index.ts';
import { setKeyCollectionAccess } from '#lib/server/services/api-key-management.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	scopes: z
		.array(
			z.object({
				collectionId: z.string().uuid(),
				access: z.enum(API_KEY_ACCESS_LEVELS),
			})
		)
		.max(1000),
});

export const POST: RequestHandler = async (event) => {
	const context = await requireKeyManagementContext(event, { reverify: true });
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	return answerKeyChange(
		event,
		() =>
			setKeyCollectionAccess(event.locals.db, context, {
				keyId: parsed.data.keyId,
				grants: parsed.data.scopes,
			}),
		() => ok({ success: true })
	);
};
