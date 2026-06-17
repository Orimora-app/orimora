import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { listUserPasskeys } from '$lib/server/services/webauthn';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const passkeys = await listUserPasskeys(event.locals.db, user.id);
	return ok({ passkeys });
};
