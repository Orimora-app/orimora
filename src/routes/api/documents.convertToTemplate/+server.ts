import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { convertDocumentToTemplate } from '#lib/server/services/templates.ts';
import { z } from 'zod';

const schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// not-found / trashed / not-readable all map to 404 (no enumeration).
	const template = await convertDocumentToTemplate(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		parsed.data.documentId
	);
	if (!template) return fail('Document not found', 404);

	return ok(template, 201);
};
