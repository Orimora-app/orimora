import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { setUserGamificationOptOut } from '#lib/server/gamification/gamification-admin.ts';

const Schema = z.object({ optOut: z.boolean() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	await setUserGamificationOptOut(event.locals.db, user.id, parsed.data.optOut);
	return ok({ optOut: parsed.data.optOut });
};
