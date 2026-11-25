import { error } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { requirePageUser, toServiceActor, mapAppError } from '#lib/server/api-helpers.ts';
import { restoreDocument } from '#lib/server/services/documents.ts';
import { permanentlyDeleteDocument, emptyTrash } from '#lib/server/services/document-cleanup.ts';
import { listDeletedDocuments } from '#lib/server/services/document-queries.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	const docs = await listDeletedDocuments(locals.db, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	return { documents: docs };
};

export const actions: Actions = {
	// ADR 0003 § 7 — every action authorizes service-side via the actor
	// (capability + per-resource ACL); the route only builds the actor and maps
	// AccessDeniedError to HTTP. H-1: purge/emptyTrash were previously called
	// teamId-only without any authorization — now closed.
	restore: async (event) => {
		const { request, locals } = event;
		const data = await request.formData();
		const id = data.get('id');
		if (typeof id !== 'string') {
			error(400, 'Missing document ID');
		}
		try {
			const restored = await restoreDocument(locals.db, toServiceActor(event), id);
			if (!restored) {
				error(404, 'Document not found in trash');
			}
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) {
				error(denied.status, denied.message);
			}
			throw err;
		}
		return { restored: true };
	},

	purge: async (event) => {
		const { request, locals } = event;
		const data = await request.formData();
		const id = data.get('id');
		if (typeof id !== 'string') {
			error(400, 'Missing document ID');
		}
		try {
			const purged = await permanentlyDeleteDocument(locals.db, toServiceActor(event), id);
			if (!purged) {
				error(404, 'Document not found in trash');
			}
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) {
				error(denied.status, denied.message);
			}
			throw err;
		}
		return { purged: true };
	},

	emptyTrash: async (event) => {
		const { locals } = event;
		try {
			const count = await emptyTrash(locals.db, toServiceActor(event));
			return { emptied: count };
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) {
				error(denied.status, denied.message);
			}
			throw err;
		}
	},
};
