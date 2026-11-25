import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { CreateTemplateSchema } from '#lib/server/schemas/templates.ts';
import { createDocumentTemplate } from '#lib/server/services/templates.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.create')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = CreateTemplateSchema.safeParse(body);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const row = await createDocumentTemplate(event.locals.db, {
		teamId: user.teamId,
		createdById: user.id,
		name: parsed.data.name,
		title: parsed.data.title,
		emoji: parsed.data.emoji,
		content: parsed.data.content,
		defaultCollectionId: parsed.data.defaultCollectionId,
	});

	if (!row) {
		return fail('Could not create template', 500);
	}

	return ok(row, 201);
};
