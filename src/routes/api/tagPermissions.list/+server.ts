import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { listTagPermissions } from '#lib/server/services/tag-permissions.ts';
import { tags } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';

const schema = z.object({ tagId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	// Listing ACLs requires tag management permission
	if (!can(capabilityUser, 'tag.manage_permissions'))
		return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// Verify tag belongs to the team
	const [tag] = await event.locals.db
		.select({ id: tags.id })
		.from(tags)
		.where(and(eq(tags.id, parsed.data.tagId), eq(tags.teamId, user.teamId)))
		.limit(1);

	if (!tag) return fail('Tag not found', 404);

	const permissions = await listTagPermissions(event.locals.db, parsed.data.tagId);
	return ok(permissions);
};
