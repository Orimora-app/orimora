import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { togglePublish } from '#lib/server/services/documents.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';
import { buildDocumentModel } from '#lib/server/services/webhooks.ts';
import { bus } from '#lib/server/event-bus.ts';
import { dispatchDocumentPublishedNotifications } from '#lib/server/services/notify.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — write-level access (capability + ACL + owner-bypass) is
	// enforced inside `togglePublish`. Closes F-03-024 (publish without check).
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const db = event.locals.db;
	const before = await findDocument(db, parsed.data.id, user.teamId);
	const hadPublished = before?.publishedAt != null;

	let result;
	try {
		result = await togglePublish(db, toServiceActor(event), parsed.data.id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
	if (!result) return fail('Document not found', 404);

	const freshDoc = await findDocument(db, parsed.data.id, user.teamId);
	const nowPublished = result.publishedAt != null;

	if (nowPublished && !hadPublished && freshDoc) {
		bus.emit({
			type: 'document.published',
			db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: freshDoc.id,
			model: buildDocumentModel(freshDoc),
		});
		dispatchDocumentPublishedNotifications(db, {
			teamId: user.teamId,
			actorId: user.id,
			actorLabel: user.name?.trim() || user.email,
			documentId: result.id,
			documentTitle: freshDoc.title,
		});
	} else if (!nowPublished && hadPublished && freshDoc) {
		bus.emit({
			type: 'document.updated',
			db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: freshDoc.id,
			model: buildDocumentModel(freshDoc),
		});
	}

	const action = result.publishedAt
		? GAMIFICATION_ACTIONS.DOCUMENT_PUBLISHED
		: GAMIFICATION_ACTIONS.DOCUMENT_UNPUBLISHED;
	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		action,
		parsed.data.id,
		'document'
	);

	return ok(result, 200, buildGamificationMeta(award));
};
