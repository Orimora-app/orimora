import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { answerKeyChange, requireKeyManagementContext } from '#lib/server/api-key-http.ts';
import { API_KEY_SCOPES } from '#lib/server/db/schema/index.ts';
import { createKey } from '#lib/server/services/api-key-management.ts';

const Schema = z.object({
	name: z.string().min(1).max(100),
	scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).optional(),
});

export const POST: RequestHandler = async (event) => {
	const context = await requireKeyManagementContext(event, { reverify: true });
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	return answerKeyChange(
		event,
		() => createKey(event.locals.db, context, { ...parsed.data, reach: 'all' }),
		({ key }) =>
			ok(
				{
					id: key.id,
					token: key.token,
					name: key.name,
					keyPrefix: key.keyPrefix,
					scopes: key.scopes,
				},
				201
			)
	);
};
