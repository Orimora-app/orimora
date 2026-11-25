import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { UpdateTemplateSchema } from '#lib/server/schemas/templates.ts';
import { updateDocumentTemplate } from '#lib/server/services/templates.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.create')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = UpdateTemplateSchema.safeParse(body);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const { id, ...patch } = parsed.data;
	const row = await updateDocumentTemplate(event.locals.db, user.teamId, id, patch);
	if (!row) {
		return fail('Template not found', 404);
	}

	return ok(row);
};
