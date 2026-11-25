import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { CreateDocumentSchema } from '#lib/server/schemas/documents.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { TEMPLATE_NOT_FOUND } from '#lib/server/services/templates.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';
import { emitDocumentCreated } from '#lib/server/services/document-events.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = CreateDocumentSchema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	let doc;
	try {
		doc = await createDocument(event.locals.db, {
			teamId: user.teamId,
			createdById: user.id,
			title: parsed.data.title,
			collectionId: parsed.data.collectionId,
			parentDocumentId: parsed.data.parentDocumentId,
			templateId: parsed.data.templateId,
		});
	} catch (e) {
		if (e instanceof Error && e.message === TEMPLATE_NOT_FOUND) {
			return fail('Template not found', 404);
		}
		throw e;
	}

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_CREATED,
		doc.id,
		'document'
	);

	// Canonical create event (shared with the v1 API + MCP). The helper applies
	// the real-title guard — content arrives later via document.updated.
	emitDocumentCreated(event.locals.db, user.teamId, user.id, doc);

	await logAuditFromEvent(event, {
		action: 'document.create',
		resourceType: 'document',
		resourceId: doc.id,
		// A3-M-21: store IDs only — never the document title. A restricted-collection
		// title in audit metadata is readable by any settings.audit admin AND exported
		// verbatim to the external SIEM sub-processor. The document is identified by
		// resourceId; the title is resolved (ACL-aware) at display time if needed.
		metadata: { collectionId: doc.collectionId },
	});

	return ok(doc, 201, buildGamificationMeta(award));
};
