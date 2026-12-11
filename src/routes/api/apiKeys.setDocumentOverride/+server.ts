import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { answerKeyChange, requireKeyManagementContext } from '#lib/server/api-key-http.ts';
import { API_KEY_ACCESS_LEVELS } from '#lib/server/db/schema/index.ts';
import { setKeyDocumentOverride } from '#lib/server/services/api-key-management.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	documentId: z.string().uuid(),
	access: z.enum(API_KEY_ACCESS_LEVELS),
});

export const POST: RequestHandler = async (event) => {
	const context = await requireKeyManagementContext(event, { reverify: true });
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	return answerKeyChange(
		event,
		() => setKeyDocumentOverride(event.locals.db, context, parsed.data),
		() => ok({ success: true })
	);
};
