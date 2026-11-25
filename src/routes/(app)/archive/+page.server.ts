import { error } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { unarchiveDocument } from '#lib/server/services/documents.ts';
import { listArchivedDocuments } from '#lib/server/services/document-queries.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	capabilityUserFromLocals,
	requirePageUser,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	const documents = await listArchivedDocuments(locals.db, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	const cu = capabilityUserFromLocals(locals);
	const canWrite = can(cu, 'document.create');
	return { documents, canWrite };
};

export const actions: Actions = {
	// ADR 0003 § 7 — `unarchiveDocument` enforces the `_any`-cap gate for
	// non-owners inside the service. The page-action keeps no own cap-check.
	unarchive: async (event) => {
		const { request, locals } = event;
		const data = await request.formData();
		const id = data.get('id');
		if (typeof id !== 'string') {
			error(400, 'Missing document ID');
		}
		try {
			const restored = await unarchiveDocument(locals.db, toServiceActor(event), id);
			if (!restored) {
				error(404, 'Document not found or not archived');
			}
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) {
				error(denied.status, denied.message);
			}
			throw err;
		}
		return { unarchived: true };
	},
};
