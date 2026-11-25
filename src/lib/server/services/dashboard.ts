/**
 * Admin-dashboard aggregate stats (A3-M-38).
 *
 * The admin-dashboard loader built these raw multi-table COUNT queries inline —
 * a layer violation (services/CLAUDE.md: all DB access + business logic lives in
 * a service, the route only does auth → call → render). Extracted here so the
 * query shape is testable and reusable.
 */
import { and, count, eq, gt, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { users, documents, collections, sessions } from '#lib/server/db/schema/index.ts';

export interface TeamDashboardStats {
	users: number;
	documents: number;
	collections: number;
	activeSessions: number;
	newUsersLast30Days: number;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Team-scoped counts for the admin dashboard. Every query filters on `teamId`
 * (tenant isolation). `nowMs` is injectable for deterministic tests.
 */
export async function getTeamDashboardStats(
	db: DbOrTx,
	teamId: string,
	nowMs: number = Date.now()
): Promise<TeamDashboardStats> {
	const thirtyDaysAgo = new Date(nowMs - THIRTY_DAYS_MS);

	const [[userCount], [docCount], [collectionCount], [activeSessionCount], [recentUserCount]] =
		await Promise.all([
			db.select({ total: count() }).from(users).where(eq(users.teamId, teamId)),
			db
				.select({ total: count() })
				.from(documents)
				.where(and(eq(documents.teamId, teamId), isNull(documents.deletedAt))),
			db
				.select({ total: count() })
				.from(collections)
				.where(
					and(
						eq(collections.teamId, teamId),
						isNull(collections.deletedAt),
						isNull(collections.archivedAt)
					)
				),
			db
				.select({ total: count() })
				.from(sessions)
				.innerJoin(users, eq(sessions.userId, users.id))
				.where(eq(users.teamId, teamId)),
			db
				.select({ total: count() })
				.from(users)
				.where(and(eq(users.teamId, teamId), gt(users.createdAt, thirtyDaysAgo))),
		]);

	return {
		users: userCount?.total ?? 0,
		documents: docCount?.total ?? 0,
		collections: collectionCount?.total ?? 0,
		activeSessions: activeSessionCount?.total ?? 0,
		newUsersLast30Days: recentUserCount?.total ?? 0,
	};
}
