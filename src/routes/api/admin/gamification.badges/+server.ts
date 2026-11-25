import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	getAllBadges,
	upsertBadge,
	deleteBadge,
} from '#lib/server/gamification/gamification-admin.ts';

const BadgeSchema = z.object({
	id: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[a-z0-9_]+$/, 'ID must be lowercase alphanumeric + underscore'),
	name: z.string().min(1).max(128),
	description: z.string().min(1).max(512),
	emoji: z.string().min(1).max(8),
	category: z.string().min(1).max(64).default('general'),
	bonusPoints: z.number().int().min(0).max(10000).default(0),
	repeatable: z.boolean().default(false),
});

const DeleteSchema = z.object({ id: z.string().min(1) });

export const GET: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const allBadges = await getAllBadges(event.locals.db);
	return ok(allBadges);
};

export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = BadgeSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const badge = await upsertBadge(event.locals.db, parsed.data);
	return ok(badge);
};

export const DELETE: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = DeleteSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const deleted = await deleteBadge(event.locals.db, parsed.data.id);
	if (!deleted) return fail('Badge not found', 404);
	return ok({ deleted: true });
};
