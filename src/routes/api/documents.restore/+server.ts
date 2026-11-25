import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { RestoreDocumentSchema } from '#lib/server/schemas/documents.ts';
import { restoreDocument } from '#lib/server/services/documents.ts';

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — `restoreDocument` enforces capability + ACL + delete_any
	// for non-owners. Restores a soft-deleted (trashed) document; point-in-time
	// rollback now lives in the collaborative history (documents.historyRestore).
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = RestoreDocumentSchema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid document ID');
	}

	const { id } = parsed.data;

	let restored;
	try {
		restored = await restoreDocument(event.locals.db, toServiceActor(event), id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	if (!restored) {
		return fail('Document not found or not in trash', 404);
	}

	return ok(restored);
};
