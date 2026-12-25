/**
 * The maintenance score of a person (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Kaizen-Score je Person"):
 * the mean value of the rated documents the person is responsible for.
 *
 * Decision E8: this number is private. It is computed for the signed-in user
 * only and never listed per person.
 */
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { collections, documents, teams } from '#lib/server/db/schema/index.ts';
import {
	meanMaintenanceValue,
	rateMaintenance,
	resolveHorizonDays,
	type MaintenanceState,
} from '#lib/maintenance-state.ts';
import { isMaintenanceExempt } from '#lib/server/services/document-maintenance.ts';

/** How many documents the score names as needing attention. */
export const SCORE_ATTENTION_LIMIT = 5;

export interface MaintenanceAttentionItem {
	id: string;
	title: string;
	emoji: string | null;
	state: 'overdue' | 'stale';
	/** Whole days since the document was last verified. */
	ageDays: number;
}

export interface PersonalMaintenanceScore {
	/** 0 to 100; `null` when none of the person's documents is rated. */
	score: number | null;
	/** Documents per state. `unrated` counts those in exempt collections. */
	counts: Record<MaintenanceState, number>;
	/** The longest unverified documents that are overdue or stale, oldest first. */
	attention: MaintenanceAttentionItem[];
}

/**
 * The score of `userId` over the documents they are responsible for. Without
 * the maintenance cycle that is every document they created
 * (`responsibleUserIdOf`). Archived documents and documents in the trash are
 * left out entirely: archiving old documents is wanted and should not show up
 * as "not rated".
 */
export async function getPersonalMaintenanceScore(
	db: DbOrTx,
	userId: string,
	teamId: string,
	now: Date
): Promise<PersonalMaintenanceScore> {
	const rows = await db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			verifiedAt: documents.verifiedAt,
			archivedAt: documents.archivedAt,
			collectionId: documents.collectionId,
			collectionExempt: collections.maintenanceExempt,
			teamHorizonDays: teams.maintenanceHorizonDays,
			inboxCollectionId: teams.inboxCollectionId,
			journalCollectionId: teams.journalCollectionId,
		})
		.from(documents)
		.innerJoin(teams, eq(teams.id, documents.teamId))
		.leftJoin(collections, eq(collections.id, documents.collectionId))
		.where(
			and(
				eq(documents.teamId, teamId),
				eq(documents.createdById, userId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.orderBy(asc(documents.verifiedAt));

	const counts: Record<MaintenanceState, number> = {
		current: 0,
		overdue: 0,
		stale: 0,
		unrated: 0,
	};
	const values: Array<number | null> = [];
	const attention: MaintenanceAttentionItem[] = [];
	for (const row of rows) {
		const rating = rateMaintenance({
			verifiedAt: row.verifiedAt,
			horizonDays: resolveHorizonDays({ teamHorizonDays: row.teamHorizonDays }),
			now,
			exempt: isMaintenanceExempt(row),
		});
		counts[rating.state] += 1;
		values.push(rating.value);
		if (
			(rating.state === 'overdue' || rating.state === 'stale') &&
			rating.ageDays !== null &&
			attention.length < SCORE_ATTENTION_LIMIT
		) {
			attention.push({
				id: row.id,
				title: row.title,
				emoji: row.emoji,
				state: rating.state,
				ageDays: rating.ageDays,
			});
		}
	}

	return { score: meanMaintenanceValue(values), counts, attention };
}
