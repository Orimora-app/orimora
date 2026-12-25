import { redirect, error } from '@sveltejs/kit';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import type { PageServerLoad, Actions } from './$types';
import { invalidateRuleCache } from '#lib/server/gamification/gamification-config.ts';
import {
	getTeamPointsExpiryDays,
	getGamificationStats,
} from '#lib/server/gamification/gamification-queries.ts';
import {
	getAllBadges,
	getAllPointRules,
	getGamificationUserOverview,
	getTeamGamificationEnabled,
	setTeamGamification,
	setTeamGamificationPointsExpiry,
	upsertBadge,
	upsertPointRule,
	deleteBadge,
	deletePointRule,
	resetUserPoints,
	adminAwardPoints,
} from '#lib/server/gamification/gamification-admin.ts';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { isCountOnlyAction } from '#lib/server/gamification/actions.ts';

const BadgeUpsertSchema = z.object({
	id: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[a-z0-9_]+$/),
	name: z.string().min(1).max(128),
	description: z.string().min(1).max(512),
	emoji: z.string().min(1).max(8),
	category: z.string().min(1).max(64).default('general'),
	bonusPoints: z.coerce.number().int().min(0).max(10000).default(0),
	conditionType: z.enum(['count', 'total_points', 'streak', 'manual']).default('manual'),
	conditionEvent: z.string().max(128).nullable().optional(),
	conditionThreshold: z.coerce.number().int().min(0).max(1000000).default(1),
});

const PointRuleSchema = z.object({
	action: z
		.string()
		.min(1)
		.max(128)
		.regex(/^[a-z0-9_.]+$/),
	points: z.coerce.number().int().min(0).max(10000),
	cooldownMinutes: z.coerce.number().int().min(0).max(525600).default(0),
	maxPerDay: z.coerce.number().int().min(0).max(10000).default(0),
	description: z.string().max(256).nullable().optional(),
});

const AwardPointsSchema = z.object({
	userId: z.string().uuid(),
	points: z.coerce.number().int().min(1).max(10000),
	reason: z.string().min(1).max(128),
});

const PointsExpirySchema = z
	.object({
		enabled: z.string().optional(),
		days: z.coerce.number().int().min(1).max(36500).default(365),
	})
	.transform((v) => ({
		enabled: v.enabled === 'true',
		days: v.days,
	}));

// ADR 0004 Phase 1.3 — was `locals.user?.role !== 'admin'` in every action
// guard. The `role`-string proxy could not represent custom groups that
// also hold `settings.gamification`. Cap-precise now and matches the
// `can(cu, 'settings.gamification')` check the load function uses.
//
// F-10-004: returns the authenticated teamId to give callers a typed
// non-null handle without forcing !-assertions throughout action bodies.
// Returns null when the check fails (callers must early-return the error).
function requireGamificationAdmin(locals: App.Locals): string | null {
	const teamId = locals.user?.teamId;
	if (!teamId) return null;
	return can(capabilityUserFromLocals(locals), 'settings.gamification') ? teamId : null;
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.gamification')) error(403, 'Admin access required');

	const teamId = locals.user.teamId;
	const [badges, stats, leaderboard, pointRules, gamificationEnabled, pointsExpiryDays] =
		await Promise.all([
			getAllBadges(locals.db),
			getGamificationStats(locals.db, teamId),
			getGamificationUserOverview(locals.db, teamId, 50),
			getAllPointRules(locals.db),
			getTeamGamificationEnabled(locals.db, teamId),
			getTeamPointsExpiryDays(locals.db, teamId),
		]);

	return {
		badges,
		stats,
		leaderboard,
		pointRules,
		gamificationEnabled,
		pointsExpiryDays,
	};
};

export const actions: Actions = {
	toggleTeamGamification: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { adminError: 'Admin role required' };
		const formData = await request.formData();
		const enabled = formData.get('enabled') === 'true';
		await setTeamGamification(locals.db, teamId, enabled);
		// F-10-006: audit admin gamification toggle.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'gamification.toggle',
			resourceType: 'team',
			resourceId: teamId,
			metadata: { enabled },
		});
		return { adminGamificationSuccess: true };
	},

	updatePointsExpiry: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { expiryError: 'Admin role required' };
		const formData = await request.formData();
		const parsed = PointsExpirySchema.safeParse({
			enabled: formData.get('enabled') ?? undefined,
			days: formData.get('days') ?? 365,
		});
		if (!parsed.success) return { expiryError: parsed.error.issues[0]?.message };
		const next = parsed.data.enabled ? parsed.data.days : null;
		await setTeamGamificationPointsExpiry(locals.db, teamId, next);
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'gamification.points_expiry_update',
			resourceType: 'team',
			resourceId: teamId,
			metadata: { expiryDays: next },
		});
		return { expirySuccess: true };
	},

	upsertBadge: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { badgeError: 'Admin role required' };
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		if (raw.conditionEvent === '') raw.conditionEvent = null as unknown as string;
		const parsed = BadgeUpsertSchema.safeParse(raw);
		if (!parsed.success) return { badgeError: parsed.error.issues[0]?.message };

		await upsertBadge(locals.db, {
			...parsed.data,
			conditionEvent: parsed.data.conditionEvent ?? null,
		});
		// F-10-006: audit badge upsert.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'badge.upsert',
			resourceType: 'badge',
			metadata: { badgeId: parsed.data.id, name: parsed.data.name },
		});
		return { badgeSuccess: true };
	},

	deleteBadge: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { badgeError: 'Admin role required' };
		const formData = await request.formData();
		const parsed = z
			.object({
				id: z
					.string()
					.min(1)
					.max(64)
					.regex(/^[a-z0-9_]+$/),
			})
			.safeParse({
				id: formData.get('id'),
			});
		if (!parsed.success) return { badgeError: 'Invalid badge ID' };
		const deleted = await deleteBadge(locals.db, parsed.data.id);
		if (!deleted) return { badgeError: 'Badge not found' };
		// F-10-006: audit badge deletion.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'badge.delete',
			resourceType: 'badge',
			metadata: { badgeId: parsed.data.id },
		});
		return { badgeSuccess: true };
	},

	upsertPointRule: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { ruleError: 'Admin role required' };
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		if (raw.description === '') raw.description = null as unknown as string;
		const parsed = PointRuleSchema.safeParse(raw);
		if (!parsed.success) return { ruleError: parsed.error.issues[0]?.message };
		// Decision E7: the engine records these with 0 points whatever a rule says.
		if (isCountOnlyAction(parsed.data.action)) {
			return { ruleError: m.settings_admin_gami_rule_count_only() };
		}

		await upsertPointRule(locals.db, {
			...parsed.data,
			description: parsed.data.description ?? null,
		});
		invalidateRuleCache();
		// F-10-006: audit point rule upsert.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'point_rule.upsert',
			resourceType: 'point_rule',
			metadata: { ruleAction: parsed.data.action, points: parsed.data.points },
		});
		return { ruleSuccess: true };
	},

	deletePointRule: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { ruleError: 'Admin role required' };
		const formData = await request.formData();
		const parsed = z
			.object({
				action: z
					.string()
					.min(1)
					.max(128)
					.regex(/^[a-z0-9_.]+$/),
			})
			.safeParse({
				action: formData.get('action'),
			});
		if (!parsed.success) return { ruleError: 'Invalid action ID' };
		const deleted = await deletePointRule(locals.db, parsed.data.action);
		if (!deleted) return { ruleError: 'Rule not found' };
		invalidateRuleCache();
		// F-10-006: audit point rule deletion.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'point_rule.delete',
			resourceType: 'point_rule',
			metadata: { ruleAction: parsed.data.action },
		});
		return { ruleSuccess: true };
	},

	resetUserPoints: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { pointsError: 'Admin role required' };
		const formData = await request.formData();
		const parsed = z.object({ userId: z.string().uuid() }).safeParse({
			userId: formData.get('userId'),
		});
		if (!parsed.success) return { pointsError: 'Invalid user ID' };
		await resetUserPoints(locals.db, parsed.data.userId, teamId);
		// F-10-006: audit admin points reset.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'points.admin_reset',
			resourceType: 'user',
			resourceId: parsed.data.userId,
		});
		return { pointsSuccess: true };
	},

	awardPoints: async ({ request, locals }) => {
		const teamId = requireGamificationAdmin(locals);
		if (!teamId) return { pointsError: 'Admin role required' };
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = AwardPointsSchema.safeParse(raw);
		if (!parsed.success) return { pointsError: parsed.error.issues[0]?.message };

		await adminAwardPoints(
			locals.db,
			parsed.data.userId,
			teamId,
			parsed.data.points,
			parsed.data.reason
		);
		// F-10-006: audit manual points award.
		await auditBestEffort(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: 'points.admin_award',
			resourceType: 'user',
			resourceId: parsed.data.userId,
			metadata: { points: parsed.data.points, reason: parsed.data.reason },
		});
		return { pointsSuccess: true };
	},
};
