import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { createPin } from '#lib/server/services/pins.ts';

const pinBodySchema = z
	.object({
		documentId: z.string().uuid('documentId must be a valid UUID'),
	})
	.strict();

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = pinBodySchema.safeParse(body);
	if (!parsed.success) {
		const msg = parsed.error.issues
			.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
			.join('; ');
		return fail(`Invalid body: ${msg}`, 400);
	}

	const pin = await createPin(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		parsed.data.documentId
	);
	if (!pin) return fail('Document not found', 404);

	return ok(pin);
};
