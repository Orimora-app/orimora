import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import {
	getEditorBlockFocusHighlight,
	getNestedDocsPosition,
} from '#lib/utils/editor-preferences.ts';
import {
	requirePageUser,
	toServiceActor,
	mapAppError,
	capabilityUserFromLocals,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { deleteDocument } from '#lib/server/services/documents.ts';
import { getDocumentBreadcrumb } from '#lib/server/services/document-breadcrumb.ts';
import { findDocument, listChildDocuments } from '#lib/server/services/document-queries.ts';
import {
	canReadDocument,
	assertResourceAccess,
	AccessDeniedError,
} from '#lib/server/services/access-control.ts';
import { listDocumentTags } from '#lib/server/services/tags.ts';
import { isStarred } from '#lib/server/services/stars.ts';
import { trackDocumentView } from '#lib/server/services/views.ts';
import { getBacklinks } from '#lib/server/services/backlinks.ts';
import { getDocumentMaintenance } from '#lib/server/services/document-maintenance.ts';
import { userIdToColor } from '#lib/server/collaboration/hocuspocus.ts';
import {
	getRequiredDocStatus,
	getRequiredDocAssignment,
} from '#lib/server/services/required-documents.ts';
import { groups } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

export const load: PageServerLoad = async ({ params, locals, depends, url }) => {
	depends('app:document');
	depends('app:document-tags');
	const user = requirePageUser(locals, url);
	const teamId = user.teamId;
	const userId = user.id;
	const access = { userId, teamId, isSystemAdmin: user.isSystemAdmin ?? false };

	const doc = await findDocument(locals.db, params.id, teamId);

	if (!doc) {
		error(404, 'Document not found');
	}

	// H-1: restricted-collection read gate. `findDocument` only scopes by team,
	// so a document in a restricted collection the user was excluded from would
	// otherwise be readable via its direct URL. Surface the same 404 as a
	// non-existent document (no enumeration).
	const canRead = await canReadDocument(locals.db, access, doc);
	if (!canRead) {
		error(404, 'Document not found');
	}

	if (doc.deletedAt) {
		error(410, 'This document is in the trash');
	}

	// A5 (OC-2): compute the effective WRITE permission with the exact same gate
	// the collab socket applies in `onAuthenticate` (write + `document.create`),
	// so the editor renders honestly read-only instead of silently swallowing
	// keystrokes the server would reject. The socket stays the enforcement
	// point — this is presentation truth, re-evaluated on each load.
	let canEdit = false;
	try {
		await assertResourceAccess(
			locals.db,
			{
				userId,
				teamId,
				isSystemAdmin: user.isSystemAdmin ?? false,
				capabilities: locals.capabilities ?? new Set(),
			},
			{ kind: 'document', id: params.id },
			'write',
			{ capability: 'document.create' }
		);
		canEdit = true;
	} catch (err) {
		if (!(err instanceof AccessDeniedError)) throw err;
	}

	// Only users who can manage required reading get the admin-facing assignment
	// indicator ("Required reading for X") — independent of whether they are in
	// the assignment's scope themselves.
	const canManageRequiredReading = can(
		capabilityUserFromLocals(locals),
		'settings.required_reading'
	);

	const [
		documentTags,
		starred,
		breadcrumb,
		backlinks,
		,
		requiredDocStatus,
		teamGroups,
		childDocuments,
		requiredDocAssignment,
		maintenance,
	] = await Promise.all([
		listDocumentTags(locals.db, params.id, teamId),
		isStarred(locals.db, userId, params.id),
		getDocumentBreadcrumb(locals.db, params.id, teamId, access),
		getBacklinks(locals.db, params.id, teamId, access),
		trackDocumentView(locals.db, userId, params.id, teamId).catch(() => {}),
		getRequiredDocStatus(locals.db, params.id, userId, teamId, user.isSystemAdmin ?? false),
		locals.db
			.select({ id: groups.id, name: groups.name })
			.from(groups)
			.where(eq(groups.teamId, teamId)),
		listChildDocuments(locals.db, params.id, teamId, access),
		canManageRequiredReading
			? getRequiredDocAssignment(locals.db, params.id, teamId)
			: Promise.resolve(null),
		getDocumentMaintenance(locals.db, params.id, teamId),
	]);

	const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	const collabUrl = `${wsProtocol}//${url.host}/collab`;

	return {
		document: doc,
		canEdit,
		documentTags,
		starred,
		breadcrumb,
		backlinks,
		editorBlockFocusHighlight: getEditorBlockFocusHighlight(user.preferences),
		nestedDocsPosition: getNestedDocsPosition(user.preferences),
		collabUrl,
		collabUser: {
			id: user.id,
			name: user.name,
			color: userIdToColor(user.id),
		},
		requiredDocStatus,
		requiredDocAssignment,
		groups: teamGroups,
		childDocuments,
		maintenance,
	};
};

export const actions: Actions = {
	// ADR 0003 § 7 — service enforces capability + ACL + delete_any-cap for
	// non-owners. Page-action just maps the AccessDeniedError to error().
	delete: async (event) => {
		const { params, locals } = event;
		try {
			const deleted = await deleteDocument(locals.db, toServiceActor(event), params.id);
			if (!deleted) {
				error(404, 'Document not found');
			}
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) {
				error(denied.status, denied.message);
			}
			throw err;
		}
		redirect(303, '/home');
	},
};
