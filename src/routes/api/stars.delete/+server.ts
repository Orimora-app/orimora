import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { deleteStar } from '#lib/server/services/stars.ts';

const Schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	await deleteStar(event.locals.db, user.id, parsed.data.documentId);
	return ok({ success: true });
};
