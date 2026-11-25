import type { RequestHandler } from '@sveltejs/kit';
import { ok, parseQuery, requireCapabilityUser, toServiceActor } from '#lib/server/api-helpers.ts';
import { listVisibleTags, listDocumentTags } from '#lib/server/services/tags.ts';
import { z } from 'zod';

const querySchema = z.object({ documentId: z.string().uuid().optional() });

export const GET: RequestHandler = async (event) => {
	const { user } = requireCapabilityUser(event);
	const { documentId } = parseQuery(event, querySchema);

	if (documentId) {
		// Per-document listing is already gated by `documentTags` joining
		// the document via FK + team scope; if the user cannot read the
		// document, the route layer above this returns 403/404. Restricted
		// tags attached to a document the user *can* read are expected to
		// be visible — they need to render in the document header.
		const result = await listDocumentTags(event.locals.db, documentId, user.teamId);
		return ok(result);
	}

	// F-03-033: previously this returned `listTags(teamId)` — leaking
	// restricted-tag names team-wide. The actor-scoped variant applies
	// per-tag ACL inside the SQL so unauthorized tags never enter the
	// response payload.
	const actor = toServiceActor(event);
	const result = await listVisibleTags(event.locals.db, actor);
	return ok(result);
};
