import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { deleteRevision } from '$lib/server/services/documents';
import { z } from 'zod';

const schema = z.object({
	revisionId: z.string().uuid(),
	documentId: z.string().uuid(),
});

/**
 * Deletes a single revision snapshot (L.05). The current (most recent)
 * revision is protected and cannot be deleted. ADR 0003 § 7 — capability +
 * ACL + delete_any-cap for non-owners enforced inside `deleteRevision`.
 * Closes F-03-024 (route had only `requireAuth`, no permission check).
 */
export const POST: RequestHandler = async (event) => {
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { revisionId, documentId } = parsed.data;
	let deleted: boolean;
	try {
		deleted = await deleteRevision(
			event.locals.db,
			toServiceActor(event),
			revisionId,
			documentId
		);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	if (!deleted) {
		return fail('Revision not found or cannot be deleted (current version is protected)', 422);
	}

	return ok({ deleted: true });
};
