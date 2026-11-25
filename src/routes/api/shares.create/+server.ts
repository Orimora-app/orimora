import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	createShare,
	createShareSchema,
	ShareDocumentNotFound,
} from '#lib/server/services/shares.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = createShareSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const share = await createShare(
			event.locals.db,
			{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
			parsed.data.documentId,
			parsed.data.includeChildDocuments
		);
		return ok(share, 201);
	} catch (err) {
		if (err instanceof ShareDocumentNotFound) {
			// Generic 404 — do NOT distinguish "wrong team" from "doesn't exist"
			// (no enumeration leak). Same surface as a missing UUID.
			return fail('Document not found', 404);
		}
		throw err;
	}
};
