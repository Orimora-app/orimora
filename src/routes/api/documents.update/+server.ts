import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { UpdateDocumentSchema } from '#lib/server/schemas/documents.ts';
import { renameDocument, updateDocument } from '#lib/server/services/documents.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { dispatchDocumentUpdatedNotifications } from '#lib/server/services/notify.ts';
import { emitDocumentContentUpdated } from '#lib/server/services/document-events.ts';

export const POST: RequestHandler = async (event) => {
	// Document content/title/fullWidth mutations need the same write capability
	// as creation. ADR 0003 § 7: `renameDocument` (title path) is migrated and
	// re-checks this capability inside the service via `assertResourceAccess`.
	// We KEEP the route-level check during the migration window because:
	//   1) it is fast-fail UX for unauthenticated/unauthorized requests,
	//   2) the content/fullWidth paths still call un-migrated services that do
	//      not yet enforce capabilities themselves.
	// Once ALL service calls in this route are migrated, this line is removed
	// and the service layer becomes the single source of truth.
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = UpdateDocumentSchema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	// The body is not written here (design v3): it reaches the server only over
	// the collaboration connection, and the store hook commits it together with
	// its side effects (`collaboration/collab-store.ts`).
	const { id, title, emoji, fullWidth } = parsed.data;
	const db = event.locals.db;
	let notifyTitle = false;

	if (title !== undefined) {
		try {
			const updated = await renameDocument(db, toServiceActor(event), id, title);
			if (!updated) return fail('Document not found', 404);
		} catch (err) {
			const mapped = mapAppError(err, event);
			if (mapped) return fail(mapped.message, mapped.status);
			throw err;
		}
		emitDocumentContentUpdated(db, user.teamId, user.id, id);
		notifyTitle = true;
	}

	if (fullWidth !== undefined) {
		try {
			const updated = await updateDocument(db, toServiceActor(event), id, { fullWidth });
			if (!updated) return fail('Document not found', 404);
		} catch (err) {
			const mapped = mapAppError(err, event);
			if (mapped) return fail(mapped.message, mapped.status);
			throw err;
		}
	}

	if (emoji !== undefined) {
		try {
			const updated = await updateDocument(db, toServiceActor(event), id, { emoji });
			if (!updated) return fail('Document not found', 404);
		} catch (err) {
			const mapped = mapAppError(err, event);
			if (mapped) return fail(mapped.message, mapped.status);
			throw err;
		}
	}

	if (notifyTitle) {
		const doc = await findDocument(db, id, user.teamId);
		dispatchDocumentUpdatedNotifications(db, {
			teamId: user.teamId,
			actorId: user.id,
			actorLabel: user.name?.trim() || user.email,
			documentId: id,
			documentTitle: doc?.title ?? 'Untitled',
		});
	}

	return ok({ id }, 200);
};
