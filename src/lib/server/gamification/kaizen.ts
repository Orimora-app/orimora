import { sql, eq, and, gte, lt, isNull, count as drizzleCount } from 'drizzle-orm';
import { documents, documentViews } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
const THIRTY_DAYS_AGO = sql`now() - interval '30 days'`;
const NINETY_DAYS_AGO = sql`now() - interval '90 days'`;

export interface KaizenScore {
	/** Docs the user revisited (viewed again after creation) in last 30 days */
	revisited: number;
	/** Docs updated (revision > 1) in last 30 days */
	refined: number;
	/** Docs updated within last 30 days */
	fresh: number;
	/** Docs not updated or viewed in 90+ days */
	stale: number;
	/** Total non-deleted, non-archived docs */
	total: number;
	/** 0–100 composite score */
	score: number;
}

/**
 * Calculates a "Kaizen Score" measuring how actively a user maintains their knowledge base.
 *
 * Components:
 * - Revisit ratio: % of docs visited in last 30 days (weighted 30%)
 * - Refinement ratio: % of docs updated in last 30 days (weighted 40%)
 * - Freshness: inverse of stale docs ratio (weighted 30%)
 */
export async function calculateKaizenScore(
	db: Db,
	userId: string,
	teamId: string
): Promise<KaizenScore> {
	const baseWhere = and(
		eq(documents.teamId, teamId),
		eq(documents.createdById, userId),
		isNull(documents.deletedAt),
		isNull(documents.archivedAt)
	);

	const [totalRow] = await db.select({ count: drizzleCount() }).from(documents).where(baseWhere);
	const total = Number(totalRow?.count ?? 0);

	if (total === 0) {
		return { revisited: 0, refined: 0, fresh: 0, stale: 0, total: 0, score: 0 };
	}

	const [revisitedRow, refinedRow, freshRow, staleRow] = await Promise.all([
		db
			.select({ count: drizzleCount() })
			.from(documentViews)
			.innerJoin(documents, eq(documentViews.documentId, documents.id))
			.where(
				and(
					eq(documentViews.userId, userId),
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt),
					isNull(documents.archivedAt),
					gte(documentViews.viewedAt, THIRTY_DAYS_AGO)
				)
			),

		db
			.select({ count: drizzleCount() })
			.from(documents)
			.where(
				and(
					baseWhere,
					sql`${documents.revision} > 1`,
					gte(documents.updatedAt, THIRTY_DAYS_AGO)
				)
			),

		db
			.select({ count: drizzleCount() })
			.from(documents)
			.where(and(baseWhere, gte(documents.updatedAt, THIRTY_DAYS_AGO))),

		db
			.select({ count: drizzleCount() })
			.from(documents)
			.where(and(baseWhere, lt(documents.updatedAt, NINETY_DAYS_AGO))),
	]);

	const revisited = Number(revisitedRow[0]?.count ?? 0);
	const refined = Number(refinedRow[0]?.count ?? 0);
	const fresh = Number(freshRow[0]?.count ?? 0);
	const stale = Number(staleRow[0]?.count ?? 0);

	const revisitRatio = Math.min(1, revisited / total);
	const refinementRatio = Math.min(1, refined / total);
	const freshnessRatio = 1 - Math.min(1, stale / total);

	const score = Math.round(revisitRatio * 30 + refinementRatio * 40 + freshnessRatio * 30);

	return { revisited, refined, fresh, stale, total, score };
}
