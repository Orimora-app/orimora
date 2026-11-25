import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { unarchiveDocument } from '#lib/server/services/documents.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — service-side authorization (assertResourceAccess + `_any`-
	// cap gate for non-owners). Route is now a thin adapter.
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	let result;
	try {
		result = await unarchiveDocument(event.locals.db, toServiceActor(event), parsed.data.id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
	if (!result) return fail('Document not found or not archived', 404);

	return ok(result);
};
