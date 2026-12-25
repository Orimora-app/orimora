/**
 * The maintenance values above the person (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Übergeordnete Werte"):
 * the same mean as the personal score, for the team and for each collection,
 * plus the list of documents behind a value.
 *
 * Who sees what (decision E8):
 *   - holders of `settings.maintenance`: the team value and every collection
 *     they can see;
 *   - whoever manages a collection (`admin` on it): that collection's value;
 *   - everyone else: nothing. There is no value per person here.
 *
 * Values are aggregates over all rated documents of the unit. The document
 * list is filtered by read access in SQL.
 */
import { and, asc, eq, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	collectionPermissions,
	collections,
	documents,
	teams,
	users,
} from '#lib/server/db/schema/index.ts';
import {
	meanMaintenanceValue,
	rateMaintenance,
	resolveHorizonDays,
	type MaintenanceState,
} from '#lib/maintenance-state.ts';
import { isMaintenanceExempt } from '#lib/server/services/document-maintenance.ts';
import { resolveDocumentReadFilter } from '#lib/server/services/access-control.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';
import { getUserGroupIds } from '#lib/server/services/groups.ts';
import { groupMemberDocumentFilter } from '#lib/server/services/maintenance-groups.ts';

/** How many documents one page of the list shows. */
export const MAINTENANCE_LIST_LIMIT = 50;

const MS_PER_DAY = 86_400_000;

export interface MaintenanceViewer {
	userId: string;
	teamId: string;
	isSystemAdmin: boolean;
	/** Holds `settings.maintenance`: sees the team value and all visible collections. */
	seesTeam: boolean;
}

export interface MaintenanceUnitValue {
	/** 0 to 100; `null` when none of the unit's documents is rated. */
	score: number | null;
	counts: Record<MaintenanceState, number>;
}

export interface CollectionMaintenanceValue extends MaintenanceUnitValue {
	id: string;
	name: string;
	icon: string | null;
	/** Marked "no maintenance", or the team's inbox or journal. */
	exempt: boolean;
}

export interface MaintenanceOverview {
	/** `null` for a viewer who only manages collections. */
	team: MaintenanceUnitValue | null;
	collections: CollectionMaintenanceValue[];
}

export interface MaintenanceListItem {
	id: string;
	title: string;
	emoji: string | null;
	state: 'overdue' | 'stale';
	/** Whole days since the document was last verified. */
	ageDays: number;
	collectionId: string | null;
	collectionName: string | null;
	/** The responsible person; `null` once the account is gone. */
	ownerId: string | null;
	ownerName: string | null;
}

export interface MaintenanceListFilter {
	collectionId?: string;
	ownerId?: string;
	/** Only documents whose responsible person is a member of this group. */
	groupId?: string;
}

export interface MaintenanceDocumentList {
	items: MaintenanceListItem[];
	/** True when more documents match than {@link MAINTENANCE_LIST_LIMIT}. */
	hasMore: boolean;
	/** The responsible persons of the matching documents, for the filter. */
	owners: Array<{ id: string; name: string }>;
}

function emptyCounts(): Record<MaintenanceState, number> {
	return { current: 0, overdue: 0, stale: 0, unrated: 0 };
}

/** The collections `viewer` manages: `admin` on them, directly or through a group. */
async function listManagedCollections(
	db: DbOrTx,
	viewer: MaintenanceViewer
): Promise<Array<{ id: string; name: string; icon: string | null; maintenanceExempt: boolean }>> {
	const groupIds = await getUserGroupIds(db, viewer.userId, viewer.teamId);
	const holder =
		groupIds.length > 0
			? or(
					eq(collectionPermissions.userId, viewer.userId),
					inArray(collectionPermissions.groupId, groupIds)
				)
			: eq(collectionPermissions.userId, viewer.userId);
	return db
		.selectDistinct({
			id: collections.id,
			name: collections.name,
			icon: collections.icon,
			maintenanceExempt: collections.maintenanceExempt,
			sortOrder: collections.sortOrder,
		})
		.from(collectionPermissions)
		.innerJoin(collections, eq(collections.id, collectionPermissions.collectionId))
		.where(
			and(
				eq(collectionPermissions.teamId, viewer.teamId),
				eq(collections.teamId, viewer.teamId),
				eq(collectionPermissions.permission, 'admin'),
				holder,
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.orderBy(asc(collections.sortOrder), asc(collections.name));
}

/** The collections whose value `viewer` may see. */
async function listViewerCollections(
	db: DbOrTx,
	viewer: MaintenanceViewer
): Promise<Array<{ id: string; name: string; icon: string | null; maintenanceExempt: boolean }>> {
	if (viewer.seesTeam) return listCollectionsVisibleTo(db, viewer);
	return listManagedCollections(db, viewer);
}

/** Whether `viewer` may open the overview at all. */
export async function canViewMaintenanceOverview(
	db: DbOrTx,
	viewer: MaintenanceViewer
): Promise<boolean> {
	if (viewer.seesTeam) return true;
	return (await listManagedCollections(db, viewer)).length > 0;
}

/**
 * The team value and the value of each collection `viewer` may see. Returns
 * `null` for a viewer who may see neither.
 */
export async function getMaintenanceOverview(
	db: DbOrTx,
	viewer: MaintenanceViewer,
	now: Date
): Promise<MaintenanceOverview | null> {
	const visible = await listViewerCollections(db, viewer);
	if (!viewer.seesTeam && visible.length === 0) return null;

	const scope = viewer.seesTeam
		? undefined
		: inArray(
				documents.collectionId,
				visible.map((c) => c.id)
			);
	const rows = await db
		.select({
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
				eq(documents.teamId, viewer.teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				scope
			)
		);

	const teamCounts = emptyCounts();
	const teamValues: Array<number | null> = [];
	const perCollection = new Map<
		string,
		{ counts: Record<MaintenanceState, number>; values: Array<number | null>; exempt: boolean }
	>();
	for (const row of rows) {
		const exempt = isMaintenanceExempt(row);
		const rating = rateMaintenance({
			verifiedAt: row.verifiedAt,
			horizonDays: resolveHorizonDays({ teamHorizonDays: row.teamHorizonDays }),
			now,
			exempt,
		});
		teamCounts[rating.state] += 1;
		teamValues.push(rating.value);
		if (row.collectionId === null) continue;
		const unit = perCollection.get(row.collectionId) ?? {
			counts: emptyCounts(),
			values: [],
			exempt,
		};
		unit.counts[rating.state] += 1;
		unit.values.push(rating.value);
		perCollection.set(row.collectionId, unit);
	}

	return {
		team: viewer.seesTeam
			? { score: meanMaintenanceValue(teamValues), counts: teamCounts }
			: null,
		collections: visible.map((collection) => {
			const unit = perCollection.get(collection.id);
			return {
				id: collection.id,
				name: collection.name,
				icon: collection.icon,
				exempt: unit?.exempt ?? collection.maintenanceExempt,
				score: unit ? meanMaintenanceValue(unit.values) : null,
				counts: unit?.counts ?? emptyCounts(),
			};
		}),
	};
}

/**
 * The overdue and stale documents behind the values, longest unverified first.
 * Only documents `viewer` may read, and only within the units whose value they
 * may see. A `collectionId` or `groupId` outside those units yields an empty
 * list.
 */
export async function listMaintenanceDocuments(
	db: DbOrTx,
	viewer: MaintenanceViewer,
	now: Date,
	filter: MaintenanceListFilter = {}
): Promise<MaintenanceDocumentList> {
	const empty: MaintenanceDocumentList = { items: [], hasMore: false, owners: [] };
	const [team] = await db
		.select({
			horizonDays: teams.maintenanceHorizonDays,
			inboxCollectionId: teams.inboxCollectionId,
			journalCollectionId: teams.journalCollectionId,
		})
		.from(teams)
		.where(eq(teams.id, viewer.teamId))
		.limit(1);
	if (!team) return empty;

	const visible = await listViewerCollections(db, viewer);
	const visibleIds = visible.map((c) => c.id);
	if (!viewer.seesTeam && visibleIds.length === 0) return empty;
	if (filter.collectionId !== undefined && !visibleIds.includes(filter.collectionId)) {
		return empty;
	}
	const groupFilter =
		filter.groupId !== undefined
			? await groupMemberDocumentFilter(db, viewer, filter.groupId)
			: undefined;
	if (groupFilter === null) return empty;

	const horizonDays = resolveHorizonDays({ teamHorizonDays: team.horizonDays });
	const cutoff = new Date(now.getTime() - horizonDays * MS_PER_DAY);
	const exemptIds = [team.inboxCollectionId, team.journalCollectionId].filter(
		(id): id is string => id !== null
	);
	const conditions: Array<SQL | undefined> = [
		eq(documents.teamId, viewer.teamId),
		isNull(documents.deletedAt),
		isNull(documents.archivedAt),
		lte(documents.verifiedAt, cutoff),
		sql`${collections.maintenanceExempt} IS NOT TRUE`,
		exemptIds.length > 0
			? sql`(${documents.collectionId} IS NULL OR ${documents.collectionId} NOT IN (${sql.join(
					exemptIds.map((id) => sql`${id}::uuid`),
					sql`, `
				)}))`
			: undefined,
		filter.collectionId !== undefined
			? eq(documents.collectionId, filter.collectionId)
			: viewer.seesTeam
				? undefined
				: inArray(documents.collectionId, visibleIds),
		groupFilter,
		await resolveDocumentReadFilter(db, viewer),
	];

	const ownerRows = await db
		.selectDistinct({ id: users.id, name: users.name })
		.from(documents)
		.innerJoin(users, eq(users.id, documents.createdById))
		.leftJoin(collections, eq(collections.id, documents.collectionId))
		.where(and(...conditions))
		.orderBy(asc(users.name));

	const rows = await db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			verifiedAt: documents.verifiedAt,
			collectionId: documents.collectionId,
			collectionName: collections.name,
			ownerId: users.id,
			ownerName: users.name,
		})
		.from(documents)
		.leftJoin(collections, eq(collections.id, documents.collectionId))
		.leftJoin(users, eq(users.id, documents.createdById))
		.where(
			and(
				...conditions,
				filter.ownerId !== undefined ? eq(documents.createdById, filter.ownerId) : undefined
			)
		)
		.orderBy(asc(documents.verifiedAt), asc(documents.id))
		.limit(MAINTENANCE_LIST_LIMIT + 1);

	const items: MaintenanceListItem[] = [];
	for (const row of rows.slice(0, MAINTENANCE_LIST_LIMIT)) {
		const rating = rateMaintenance({ verifiedAt: row.verifiedAt, horizonDays, now });
		if ((rating.state !== 'overdue' && rating.state !== 'stale') || rating.ageDays === null) {
			continue;
		}
		items.push({
			id: row.id,
			title: row.title,
			emoji: row.emoji,
			state: rating.state,
			ageDays: rating.ageDays,
			collectionId: row.collectionId,
			collectionName: row.collectionName,
			ownerId: row.ownerId,
			ownerName: row.ownerName,
		});
	}
	return {
		items,
		hasMore: rows.length > MAINTENANCE_LIST_LIMIT,
		owners: ownerRows.map((owner) => ({ id: owner.id, name: owner.name ?? '' })),
	};
}
