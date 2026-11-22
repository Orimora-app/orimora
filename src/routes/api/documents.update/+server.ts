import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
	toServiceActor,
	mapAppError,
} from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { UpdateDocumentSchema } from '$lib/server/schemas/documents';
import { renameDocument, updateDocument } from '$lib/server/services/documents';
import { saveEditorBody } from '$lib/server/collaboration/editor-save';
import { findDocument } from '$lib/server/services/document-queries';
import { notify, dispatchDocumentUpdatedNotifications } from '$lib/server/services/notify';
import { listDocumentReaderIds } from '$lib/server/services/access-control';
import { awardPoints } from '$lib/server/gamification/gamification-engine';
import {
	GAMIFICATION_ACTIONS,
	resolveDocumentUpdateAction,
	type GamificationAction,
} from '$lib/server/gamification/actions';
import { emitDocumentContentUpdated } from '$lib/server/services/document-events';
import { resolveNewMentions } from '$lib/server/services/mentions';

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

	const { id, title, emoji, content, text, fullWidth } = parsed.data;
	const db = event.locals.db;
	let meta;
	let notifyContentOrTitle = false;
	let mentionDiff: Awaited<ReturnType<typeof resolveNewMentions>> = [];

	if (content !== undefined) {
		const before = await findDocument(db, id, user.teamId);
		const prevContent = before?.content ?? null;

		let updated;
		try {
			updated = await saveEditorBody(db, toServiceActor(event), id, content, text ?? '');
		} catch (err) {
			const mapped = mapAppError(err, event);
			if (mapped) return fail(mapped.message, mapped.status);
			throw err;
		}
		if (!updated) return fail('Document not found', 404);
		// One edit awards exactly one action (no point stacking) — resolved from the
		// pre-edit row (`before`: createdById + updatedAt). Falls back to a plain
		// update if the pre-edit row could not be loaded.
		const updateAction: GamificationAction = before
			? resolveDocumentUpdateAction({
					actorId: user.id,
					ownerId: before.createdById,
					lastUpdatedAt: before.updatedAt,
				})
			: GAMIFICATION_ACTIONS.DOCUMENT_UPDATED;
		const award = await awardPoints(db, user.id, user.teamId, updateAction, id, 'document');
		meta = buildGamificationMeta(award);
		// A3-H-20: backlink maintenance lives inside the save service — no
		// per-route call needed (and it is atomic with the content write).
		emitDocumentContentUpdated(db, user.teamId, user.id, id);

		// N-3: skip the reader fan-out + mention diff for a no-op save (autosave
		// re-sends identical content on focus churn). The server-side cooldown is
		// the hard guard; this trims the obvious no-ops at the source.
		if (updated.contentChanged) {
			notifyContentOrTitle = true;
			// Diff mentions: only newly-added user mentions trigger a ping. Diffed
			// against the authoritative body the save returns — on a collaborative
			// document the request body is discarded and may be stale.
			mentionDiff = await resolveNewMentions(
				db,
				user.teamId,
				user.id,
				prevContent,
				updated.content
			);
		}
	}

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
		notifyContentOrTitle = true;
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

	if (notifyContentOrTitle) {
		const doc = await findDocument(db, id, user.teamId);
		const docTitle = doc?.title ?? 'Untitled';
		const actorLabel = user.name?.trim() || user.email;
		dispatchDocumentUpdatedNotifications(db, {
			teamId: user.teamId,
			actorId: user.id,
			actorLabel,
			documentId: id,
			documentTitle: docTitle,
		});

		// A3-M-19: only ping mentioned users who can read the document — a mention
		// must not leak a restricted-collection doc's title to someone excluded
		// from the collection. (Reader scoping mirrors the team fan-out above.)
		const mentionReaderIds = doc
			? new Set(await listDocumentReaderIds(db, user.teamId, doc))
			: new Set<string>();

		// Direct ping for each newly mentioned user (separate from the team fan-out,
		// so that the mentioned person on their own team also sees the notification
		// as a "mention" in the bell feed – not only as "document_updated").
		for (const target of mentionDiff) {
			if (!mentionReaderIds.has(target.userId)) continue;
			void notify(db, {
				userId: target.userId,
				teamId: user.teamId,
				template: {
					type: 'mention',
					actorLabel,
					documentTitle: docTitle,
				},
				entityId: id,
				entityType: 'document',
				actorId: user.id,
				url: `/doc/${id}`,
			});
		}
	}

	return ok({ id }, 200, meta);
};
