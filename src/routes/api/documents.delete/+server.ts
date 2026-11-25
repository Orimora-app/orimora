import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { DeleteDocumentSchema } from '#lib/server/schemas/documents.ts';
import { deleteDocument } from '#lib/server/services/documents.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { buildDocumentModel } from '#lib/server/services/webhooks.ts';
import { bus } from '#lib/server/event-bus.ts';

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — `deleteDocument` enforces capability + ACL + the
	// destructive `document.delete_any` cap-gate for non-owners. Owners may
	// always delete their own docs. Route is a thin adapter — no own cap-check.
	// (Closes F-03-002: route used to accept `document.create` for any member.)
	const { user } = requireAuth(event);

	const body = await parseBody(event);
	const parsed = DeleteDocumentSchema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid document ID');
	}

	const docSnapshot = await findDocument(event.locals.db, parsed.data.id, user.teamId);
	let deleted;
	try {
		deleted = await deleteDocument(event.locals.db, toServiceActor(event), parsed.data.id);
	} catch (err) {
		const mapped = mapAppError(err, event);
		if (mapped) return fail(mapped.message, mapped.status);
		throw err;
	}

	if (!deleted) {
		return fail('Document not found', 404);
	}

	if (docSnapshot) {
		bus.emit({
			type: 'document.deleted',
			db: event.locals.db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: docSnapshot.id,
			model: buildDocumentModel(docSnapshot),
		});
	}

	await logAuditFromEvent(event, {
		action: 'document.delete',
		resourceType: 'document',
		resourceId: deleted.id,
		// A3-M-21: store IDs only — never the document title (restricted-collection
		// content readable by audit admins + exported verbatim to the SIEM sink).
		metadata: {
			descendantCount: deleted.descendantCount,
		},
		severity: 'warning',
	});

	// descendantCount lets the client show "1 + 4 documents moved to trash"
	// without an extra round-trip.
	return ok({ id: deleted.id, descendantCount: deleted.descendantCount });
};
