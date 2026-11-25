import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { getShareForDocument } from '#lib/server/services/shares.ts';
import { z } from 'zod';

const schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const share = await getShareForDocument(event.locals.db, parsed.data.documentId, user.teamId);
	return ok(share);
};
