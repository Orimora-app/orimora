import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { TemplateIdSchema } from '$lib/server/schemas/templates';
import { duplicateDocumentTemplate } from '$lib/server/services/templates';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.create')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = TemplateIdSchema.safeParse(body);
	if (!parsed.success) {
		return fail('Invalid template id');
	}

	const row = await duplicateDocumentTemplate(
		event.locals.db,
		user.teamId,
		parsed.data.id,
		user.id
	);
	if (!row) {
		return fail('Template not found', 404);
	}

	return ok(row, 201);
};
