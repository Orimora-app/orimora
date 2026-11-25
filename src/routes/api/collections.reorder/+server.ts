import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { z } from 'zod';
import { reorderCollections, listCollections } from '#lib/server/services/collections.ts';
import { getUserGroupIds } from '#lib/server/services/groups.ts';

const Schema = z.object({
	items: z
		.array(z.object({ id: z.string().uuid(), sortOrder: z.number().int().min(0) }))
		.min(1)
		.max(200),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	// H-3: reordering mutates team-wide sort order — gate on `collection.create`
	// (Viewers must not reshuffle the team's collections; previously this route
	// had no capability check at all).
	if (!can(capabilityUser, 'collection.create')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	// H-3: restrict reordering to collections the caller can actually see.
	// Read-visibility (not the strict owner/ACL write model) is the right gate
	// here — reordering is a cosmetic sidebar action over already-visible
	// collections, so this blocks shuffling hidden restricted collections
	// without breaking reordering of shared unrestricted ones.
	const groupIds = await getUserGroupIds(event.locals.db, user.id, user.teamId);
	const visible = await listCollections(event.locals.db, user.teamId, {
		userId: user.id,
		groupIds,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	const visibleIds = new Set(visible.map((c) => c.id));
	if (parsed.data.items.some((item) => !visibleIds.has(item.id))) {
		return fail('Collection not found', 404);
	}

	await reorderCollections(event.locals.db, user.teamId, parsed.data.items);
	return ok({ reordered: parsed.data.items.length });
};
