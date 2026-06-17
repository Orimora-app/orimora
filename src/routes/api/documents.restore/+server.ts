import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { RestoreDocumentSchema } from '$lib/server/schemas/documents';
import { restoreDocument, restoreDocumentFromRevision } from '$lib/server/services/documents';

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — `restoreDocument` enforces capability + ACL + delete_any
	// for non-owners. `restoreDocumentFromRevision` (revision rollback) keeps
	// its current shape until Welle 4 — tracked in the migration TODO.
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = RestoreDocumentSchema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid document ID');
	}

	const { id, revisionId } = parsed.data;

	if (revisionId) {
		const updated = await restoreDocumentFromRevision(
			event.locals.db,
			id,
			revisionId,
			user.teamId,
			user.id
		);
		if (!updated) {
			return fail('Document or revision not found', 404);
		}
		return ok({ ...updated, restoredFromRevision: true as const });
	}

	let restored;
	try {
		restored = await restoreDocument(event.locals.db, toServiceActor(event), id);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	if (!restored) {
		return fail('Document not found or not in trash', 404);
	}

	return ok(restored);
};
