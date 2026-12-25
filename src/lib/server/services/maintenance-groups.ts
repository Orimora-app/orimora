/**
 * The maintenance value of a group (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Übergeordnete Werte"):
 * the mean over the rated documents whose responsible person is a member.
 *
 * Only holders of `settings.maintenance` see it, and only for groups with at
 * least {@link MAINTENANCE_GROUP_MIN_MEMBERS} members: below that the value
 * of a group turns into the value of a person. System groups are roles, not
 * units of work, and are left out.
 */
import { and, asc, count, eq, gte, inArray, isNull, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	collections,
	documents,
	groupMemberships,
	groups,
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
import type {
	MaintenanceUnitValue,
	MaintenanceViewer,
} from '#lib/server/services/maintenance-overview.ts';

/** A group below this size gets no value. */
export const MAINTENANCE_GROUP_MIN_MEMBERS = 5;

export interface GroupMaintenanceValue extends MaintenanceUnitValue {
	id: string;
	name: string;
	color: string | null;
	memberCount: number;
}

interface RatedGroup {
	id: string;
	name: string;
	color: string | null;
	memberCount: number;
}

/** The groups that get a value for `viewer`; empty without `settings.maintenance`. */
async function listRatedGroups(
	db: DbOrTx,
	viewer: MaintenanceViewer,
	groupId?: string
): Promise<RatedGroup[]> {
	if (!viewer.seesTeam) return [];
	return db
		.select({
			id: groups.id,
			name: groups.name,
			color: groups.color,
			memberCount: count(users.id),
		})
		.from(groups)
		.innerJoin(groupMemberships, eq(groupMemberships.groupId, groups.id))
		.innerJoin(
			users,
			and(eq(users.id, groupMemberships.userId), eq(users.teamId, viewer.teamId))
		)
		.where(
			and(
				eq(groups.teamId, viewer.teamId),
				eq(groups.isSystem, false),
				groupId !== undefined ? eq(groups.id, groupId) : undefined
			)
		)
		.groupBy(groups.id)
		.having(gte(count(users.id), MAINTENANCE_GROUP_MIN_MEMBERS))
		.orderBy(asc(groups.name));
}

/** The value of every group `viewer` may see one for. */
export async function getGroupMaintenanceValues(
	db: DbOrTx,
	viewer: MaintenanceViewer,
	now: Date
): Promise<GroupMaintenanceValue[]> {
	const rated = await listRatedGroups(db, viewer);
	if (rated.length === 0) return [];

	const rows = await db
		.select({
			groupId: groupMemberships.groupId,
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
		.innerJoin(groupMemberships, eq(groupMemberships.userId, documents.createdById))
		.leftJoin(collections, eq(collections.id, documents.collectionId))
		.where(
			and(
				eq(documents.teamId, viewer.teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				inArray(
					groupMemberships.groupId,
					rated.map((group) => group.id)
				)
			)
		);

	const perGroup = new Map<
		string,
		{ counts: Record<MaintenanceState, number>; values: Array<number | null> }
	>();
	for (const row of rows) {
		const rating = rateMaintenance({
			verifiedAt: row.verifiedAt,
			horizonDays: resolveHorizonDays({ teamHorizonDays: row.teamHorizonDays }),
			now,
			exempt: isMaintenanceExempt(row),
		});
		const unit = perGroup.get(row.groupId) ?? {
			counts: { current: 0, overdue: 0, stale: 0, unrated: 0 },
			values: [],
		};
		unit.counts[rating.state] += 1;
		unit.values.push(rating.value);
		perGroup.set(row.groupId, unit);
	}

	return rated.map((group) => {
		const unit = perGroup.get(group.id);
		return {
			...group,
			score: unit ? meanMaintenanceValue(unit.values) : null,
			counts: unit?.counts ?? { current: 0, overdue: 0, stale: 0, unrated: 0 },
		};
	});
}

/**
 * The condition "the responsible person is a member of this group", for the
 * document list. `null` when `viewer` may not see a value for the group, so
 * the list cannot be used to read a group that is too small.
 */
export async function groupMemberDocumentFilter(
	db: DbOrTx,
	viewer: MaintenanceViewer,
	groupId: string
): Promise<SQL | null> {
	const [group] = await listRatedGroups(db, viewer, groupId);
	if (!group) return null;
	return inArray(
		documents.createdById,
		db
			.select({ userId: groupMemberships.userId })
			.from(groupMemberships)
			.where(eq(groupMemberships.groupId, group.id))
	);
}
