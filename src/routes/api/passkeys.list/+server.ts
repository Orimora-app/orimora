import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listUserPasskeys } from '#lib/server/services/webauthn.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const passkeys = await listUserPasskeys(event.locals.db, user.id);
	return ok({ passkeys });
};
