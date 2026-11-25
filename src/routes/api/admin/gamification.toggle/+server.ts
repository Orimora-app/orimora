import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	setTeamGamification,
	getTeamGamificationEnabled,
} from '#lib/server/gamification/gamification-admin.ts';

const Schema = z.object({ enabled: z.boolean() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	await setTeamGamification(event.locals.db, user.teamId, parsed.data.enabled);
	return ok({ enabled: parsed.data.enabled });
};

export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const enabled = await getTeamGamificationEnabled(event.locals.db, user.teamId);
	return ok({ enabled });
};
