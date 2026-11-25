import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { TemplateIdSchema } from '#lib/server/schemas/templates.ts';
import { deleteDocumentTemplate } from '#lib/server/services/templates.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.delete_any')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = TemplateIdSchema.safeParse(body);
	if (!parsed.success) {
		return fail('Invalid template id');
	}

	const row = await deleteDocumentTemplate(event.locals.db, parsed.data.id, user.teamId);
	if (!row) {
		return fail('Template not found', 404);
	}

	return ok({ id: row.id });
};
