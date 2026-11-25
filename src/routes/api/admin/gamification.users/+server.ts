import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	getGamificationStats,
	getLeaderboard,
} from '#lib/server/gamification/gamification-queries.ts';
import { resetUserPoints, adminAwardPoints } from '#lib/server/gamification/gamification-admin.ts';

const ResetSchema = z.object({ userId: z.string().uuid() });

const AwardSchema = z.object({
	userId: z.string().uuid(),
	points: z.number().int().min(1).max(10000),
	reason: z.string().min(1).max(128),
});

export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const [stats, leaderboard] = await Promise.all([
		getGamificationStats(event.locals.db, user.teamId),
		getLeaderboard(event.locals.db, user.teamId, 50),
	]);

	return ok({ stats, leaderboard });
};

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.gamification')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const action = (body as Record<string, unknown>)?.action;

	if (action === 'reset') {
		const parsed = ResetSchema.safeParse(body);
		if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

		await resetUserPoints(event.locals.db, parsed.data.userId, user.teamId);
		return ok({ reset: true });
	}

	if (action === 'award') {
		const parsed = AwardSchema.safeParse(body);
		if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

		await adminAwardPoints(
			event.locals.db,
			parsed.data.userId,
			user.teamId,
			parsed.data.points,
			parsed.data.reason
		);
		return ok({ awarded: parsed.data.points });
	}

	return fail('Unknown action', 400);
};
