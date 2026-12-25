/**
 * Gamification config & caching (service.ts decomposition, PR-5).
 *
 * Team-gamification flags + point-rule caches (60s TTL), the expiry predicate,
 * and one-shot seeding. These are the shared primitives the engine and the read
 * queries depend on — so this module imports nothing from its siblings (the
 * dependency arrows all point INTO config, keeping the cluster acyclic).
 */
import { eq, gte, sql, type SQL } from 'drizzle-orm';
import { pointEvents, badges, pointRules, teams } from '#lib/server/db/schema/index.ts';
import { DEFAULT_BADGES, DEFAULT_POINT_RULES } from './badges';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';

// ─── Team-config cache (TTL 60s) ─────────────────────────────────────────────
// Holds gamification flags that are queried on the hot path (awardPoints,
// leaderboards). Same TTL as the rule cache.

interface CachedTeamConfig {
	enabled: boolean;
	expiryDays: number | null;
	cachedAt: number;
}

const TEAM_CONFIG_TTL_MS = 60_000;
const teamConfigCache = new Map<string, CachedTeamConfig>();

export async function getTeamConfig(db: Db, teamId: string): Promise<CachedTeamConfig> {
	const cached = teamConfigCache.get(teamId);
	const now = Date.now();
	if (cached && now - cached.cachedAt < TEAM_CONFIG_TTL_MS) return cached;

	const [row] = await db
		.select({
			enabled: teams.gamificationEnabled,
			expiryDays: teams.gamificationPointsExpiryDays,
		})
		.from(teams)
		.where(eq(teams.id, teamId));

	const fresh: CachedTeamConfig = {
		enabled: row?.enabled ?? true,
		expiryDays: row?.expiryDays ?? null,
		cachedAt: now,
	};
	teamConfigCache.set(teamId, fresh);
	return fresh;
}

/** Call after admin updates a team's gamification settings. */
export function invalidateTeamConfigCache(teamId?: string): void {
	if (teamId) teamConfigCache.delete(teamId);
	else teamConfigCache.clear();
}

/**
 * Returns a SQL `created_at >= …` predicate when the team has an expiry
 * window configured, otherwise `undefined` (= no filter).
 *
 * Applied to: XP totals, leaderboards, total_points-badge evaluation, team stats.
 * NOT applied to: streaks, count-based badge evaluation, already-earned badges.
 */
export function pointsExpiryWhere(expiryDays: number | null): SQL | undefined {
	if (expiryDays == null || expiryDays <= 0) return undefined;
	return gte(pointEvents.createdAt, sql`now() - make_interval(days => ${expiryDays})`);
}

// ─── Rule cache (TTL 60s, rules rarely change) ──────────────────────────────

interface CachedRules {
	rules: Map<string, typeof pointRules.$inferSelect>;
	expiresAt: number;
}

let ruleCache: CachedRules | null = null;
const RULE_CACHE_TTL_MS = 60_000;

export async function getCachedRule(
	db: Db,
	action: string
): Promise<typeof pointRules.$inferSelect | undefined> {
	const now = Date.now();
	if (!ruleCache || now > ruleCache.expiresAt) {
		const allRules = await db.select().from(pointRules);
		const map = new Map<string, typeof pointRules.$inferSelect>();
		for (const r of allRules) map.set(r.action, r);
		ruleCache = { rules: map, expiresAt: now + RULE_CACHE_TTL_MS };
	}
	return ruleCache.rules.get(action);
}

/** Call after admin edits point rules to force fresh data on next award. */
export function invalidateRuleCache(): void {
	ruleCache = null;
}

// ─── Seeding ──────────────────────────────────────────────────────────────────

/**
 * Upserts default badges + point rules into the DB. Safe to call on every startup.
 */
export async function seedBadges(db: Db): Promise<void> {
	await db.transaction(async (tx) => {
		for (const def of DEFAULT_BADGES) {
			await tx
				.insert(badges)
				.values(def)
				.onConflictDoUpdate({
					target: badges.id,
					set: {
						name: def.name,
						description: def.description,
						emoji: def.emoji,
						category: def.category,
						bonusPoints: def.bonusPoints,
						conditionType: def.conditionType,
						conditionEvent: def.conditionEvent,
						conditionThreshold: def.conditionThreshold,
						hidden: def.hidden ?? false,
					},
				});
		}

		for (const rule of DEFAULT_POINT_RULES) {
			await tx
				.insert(pointRules)
				.values(rule)
				.onConflictDoUpdate({
					target: pointRules.action,
					set: {
						points: rule.points,
						cooldownMinutes: rule.cooldownMinutes,
						maxPerDay: rule.maxPerDay,
						description: rule.description,
					},
				});
		}
	});
}

// ─── Streak calculation ───────────────────────────────────────────────────────

/**
 * Calculates the current consecutive-day streak for a user.
 * A streak counts today or yesterday as the latest active day.
 * Uses the gap-and-islands approach from the gameability reference.
 *
 * Lives here (config, the shared leaf) rather than in the engine, so the read
 * queries can use it without the queries→engine coupling (I-1).
 */
export async function calculateStreak(db: Db, userId: string, teamId: string): Promise<number> {
	const result = await db.execute(sql`
		WITH daily_activity AS (
			SELECT DISTINCT DATE(${pointEvents.createdAt} AT TIME ZONE 'UTC') AS active_date
			FROM ${pointEvents}
			WHERE ${pointEvents.userId} = ${userId}
				AND ${pointEvents.teamId} = ${teamId}
				AND ${pointEvents.createdAt} > NOW() - INTERVAL '365 days'
		),
		streak_calc AS (
			SELECT
				active_date,
				active_date - (ROW_NUMBER() OVER (ORDER BY active_date))::integer AS grp
			FROM daily_activity
		),
		streaks AS (
			SELECT
				MAX(active_date) AS streak_end,
				COUNT(*) AS streak_length
			FROM streak_calc
			GROUP BY grp
		)
		SELECT streak_length
		FROM streaks
		WHERE streak_end >= CURRENT_DATE - INTERVAL '1 day'
		ORDER BY streak_end DESC
		LIMIT 1
	`);

	return Number(result[0]?.streak_length ?? 0);
}
