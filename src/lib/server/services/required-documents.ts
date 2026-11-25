import {
	eq,
	and,
	or,
	isNull,
	ilike,
	inArray,
	sql,
	desc,
	asc,
	count,
	countDistinct,
} from 'drizzle-orm';
import {
	requiredDocuments,
	requiredDocumentGroups,
	requiredDocumentCompletions,
	documents,
	users,
	groups,
	groupMemberships,
} from '#lib/server/db/schema/index.ts';
import type { NewRequiredDocument } from '#lib/server/db/schema/required-documents.ts';
import { canReadDocument } from '#lib/server/services/access-control.ts';
import { logger } from '#lib/server/logger.ts';
import { InfrastructureError } from '#lib/server/errors.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { notificationRepository } from '#lib/server/repositories/notificationRepository.ts';

// ─── Target-group helpers (Option A: scope='group' targets the join table) ────

/** Group IDs a single required document targets (empty for team-scope). */
async function getTargetGroupIds(db: Db, requiredDocumentId: string): Promise<string[]> {
	const rows = await db
		.select({ groupId: requiredDocumentGroups.groupId })
		.from(requiredDocumentGroups)
		.where(eq(requiredDocumentGroups.requiredDocumentId, requiredDocumentId));
	return rows.map((r) => r.groupId);
}

/** Bulk `requiredDocumentId → [{id,name}]` for a set of required documents. */
async function getTargetGroupsBulk(
	db: Db,
	requiredDocumentIds: readonly string[]
): Promise<Map<string, Array<{ id: string; name: string }>>> {
	const map = new Map<string, Array<{ id: string; name: string }>>();
	if (requiredDocumentIds.length === 0) return map;
	const rows = await db
		.select({
			requiredDocumentId: requiredDocumentGroups.requiredDocumentId,
			groupId: groups.id,
			groupName: groups.name,
		})
		.from(requiredDocumentGroups)
		.innerJoin(groups, eq(requiredDocumentGroups.groupId, groups.id))
		.where(inArray(requiredDocumentGroups.requiredDocumentId, [...requiredDocumentIds]));
	for (const r of rows) {
		const list = map.get(r.requiredDocumentId) ?? [];
		list.push({ id: r.groupId, name: r.groupName });
		map.set(r.requiredDocumentId, list);
	}
	return map;
}

// ─── Scope resolution ───────────────────────────────────────────────────────

/**
 * User IDs a required document applies to, based on scope:
 *   - 'team'  → all active team members
 *   - 'group' → active members of ANY of the target groups (`groupIds`)
 *
 * (Option A: the legacy 'role' scope is gone — roles are the system groups.)
 */
export async function getAffectedUserIds(
	db: Db,
	teamId: string,
	scope: string,
	groupIds: readonly string[] = []
): Promise<string[]> {
	if (scope === 'group') {
		if (groupIds.length === 0) return [];
		const rows = await db
			.selectDistinct({ userId: groupMemberships.userId })
			.from(groupMemberships)
			.innerJoin(users, eq(groupMemberships.userId, users.id))
			.where(
				and(
					inArray(groupMemberships.groupId, [...groupIds]),
					eq(users.teamId, teamId),
					isNull(users.suspendedAt)
				)
			);
		return rows.map((r) => r.userId);
	}

	// team-wide
	const rows = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.teamId, teamId), isNull(users.suspendedAt)));
	return rows.map((r) => r.id);
}

/**
 * Whether a user falls within a required document's scope. Shared by the
 * completion gate (F3) and status checks. `team` → everyone; `group` → the user
 * is a member of at least one target group.
 */
async function isUserInScope(
	db: Db,
	scope: string,
	groupIds: readonly string[],
	userId: string
): Promise<boolean> {
	if (scope === 'team') return true;
	if (scope === 'group') {
		if (groupIds.length === 0) return false;
		const [membership] = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(
				and(
					eq(groupMemberships.userId, userId),
					inArray(groupMemberships.groupId, [...groupIds])
				)
			)
			.limit(1);
		return !!membership;
	}
	return false;
}

// ─── CRUD ───────────────────────────────────────────────────────────────────

/**
 * Creates a required document. For `scope='group'`, `groupIds` become the target
 * groups (multi-group) in `required_document_groups`. Document + join rows are
 * written atomically.
 */
export async function createRequiredDocument(
	db: Db,
	data: NewRequiredDocument,
	groupIds: readonly string[] = []
): Promise<typeof requiredDocuments.$inferSelect> {
	return db.transaction(async (tx) => {
		const row = firstRowOrThrow(
			await tx.insert(requiredDocuments).values(data).returning(),
			'createRequiredDocument'
		);
		if (data.scope === 'group' && groupIds.length > 0) {
			await tx
				.insert(requiredDocumentGroups)
				.values(groupIds.map((groupId) => ({ requiredDocumentId: row.id, groupId })))
				.onConflictDoNothing();
		}
		return row;
	});
}

export async function deleteRequiredDocument(db: Db, id: string, teamId: string): Promise<boolean> {
	const result = await db
		.delete(requiredDocuments)
		.where(and(eq(requiredDocuments.id, id), eq(requiredDocuments.teamId, teamId)))
		.returning({ id: requiredDocuments.id });
	return result.length > 0;
}

/**
 * User marks a required document as completed.
 *
 * Defense-in-depth (closes F-03-032): resolves the required document within
 * `teamId` first — a NOT-FOUND return value (`false`) is indistinguishable from
 * "already complete", so no team-enumeration leak. F3: only a user the document
 * is actually required of may complete it (no out-of-scope point farming).
 *
 * Returns `true` on a successful insert (or idempotent no-op when already
 * complete), `false` when the document is not in the team or the user is out of
 * scope.
 */
export async function completeRequiredDocument(
	db: Db,
	requiredDocumentId: string,
	userId: string,
	teamId: string
): Promise<boolean> {
	try {
		const [target] = await db
			.select({ id: requiredDocuments.id, scope: requiredDocuments.scope })
			.from(requiredDocuments)
			.where(
				and(
					eq(requiredDocuments.id, requiredDocumentId),
					eq(requiredDocuments.teamId, teamId)
				)
			)
			.limit(1);
		if (!target) return false;

		const groupIds =
			target.scope === 'group' ? await getTargetGroupIds(db, requiredDocumentId) : [];
		if (!(await isUserInScope(db, target.scope, groupIds, userId))) {
			return false;
		}

		await db
			.insert(requiredDocumentCompletions)
			.values({ requiredDocumentId, userId })
			.onConflictDoNothing();
		return true;
	} catch (err) {
		// H-1: `false` here is overloaded with the legitimate "not in scope" outcome
		// above — swallowing a DB failure into `false` made an outage look like a
		// business no-op (generic 4xx). Rethrow as a classified infrastructure error
		// so it surfaces as a tracked 5xx instead (mirrors sendMagicLink.ts).
		logger.error('completeRequiredDocument failed', {
			requiredDocumentId,
			userId,
			teamId,
			error: err instanceof Error ? err.message : String(err),
		});
		throw new InfrastructureError('db', { cause: err });
	}
}

// ─── User queries ───────────────────────────────────────────────────────────

export interface OpenRequiredDoc {
	requiredDocumentId: string;
	documentId: string;
	title: string;
	emoji: string | null;
	note: string | null;
	dueDate: Date | null;
	scope: string;
	createdAt: Date;
}

/**
 * Open (not-yet-completed) required documents for a user, scope-aware (team or
 * any of the target groups) and filtered to documents the user can actually read.
 */
export async function getOpenRequiredDocuments(
	db: Db,
	userId: string,
	teamId: string,
	isSystemAdmin = false
): Promise<OpenRequiredDoc[]> {
	const userGroups = await db
		.select({ groupId: groupMemberships.groupId })
		.from(groupMemberships)
		.where(eq(groupMemberships.userId, userId));
	const userGroupIds = new Set(userGroups.map((g) => g.groupId));

	const rows = await db
		.select({
			requiredDocumentId: requiredDocuments.id,
			documentId: requiredDocuments.documentId,
			title: documents.title,
			emoji: documents.emoji,
			note: requiredDocuments.note,
			dueDate: requiredDocuments.dueDate,
			scope: requiredDocuments.scope,
			createdAt: requiredDocuments.createdAt,
			completionId: requiredDocumentCompletions.id,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(requiredDocuments)
		.innerJoin(documents, eq(requiredDocuments.documentId, documents.id))
		.leftJoin(
			requiredDocumentCompletions,
			and(
				eq(requiredDocumentCompletions.requiredDocumentId, requiredDocuments.id),
				eq(requiredDocumentCompletions.userId, userId)
			)
		)
		.where(
			and(
				eq(requiredDocuments.teamId, teamId),
				isNull(requiredDocumentCompletions.id),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.orderBy(requiredDocuments.dueDate, requiredDocuments.createdAt);

	// Target groups for the group-scoped candidates (one bulk query).
	const groupScopedIds = rows.filter((r) => r.scope === 'group').map((r) => r.requiredDocumentId);
	const targetGroups = await getTargetGroupsBulk(db, groupScopedIds);

	const inScope = rows.filter((row) => {
		if (row.scope === 'team') return true;
		if (row.scope === 'group') {
			const targets = targetGroups.get(row.requiredDocumentId) ?? [];
			return targets.some((g) => userGroupIds.has(g.id));
		}
		return false;
	});

	// F2: never surface a document the user cannot read (restricted collection).
	const access = { userId, teamId, isSystemAdmin };
	const readable = isSystemAdmin
		? inScope
		: (
				await Promise.all(
					inScope.map(async (row) => ({
						row,
						ok: await canReadDocument(db, access, {
							id: row.documentId,
							collectionId: row.collectionId,
							createdById: row.createdById,
						}),
					}))
				)
			)
				.filter((r) => r.ok)
				.map((r) => r.row);

	return readable.map((row) => ({
		requiredDocumentId: row.requiredDocumentId,
		documentId: row.documentId,
		title: row.title,
		emoji: row.emoji,
		note: row.note,
		dueDate: row.dueDate,
		scope: row.scope,
		createdAt: row.createdAt,
	}));
}

export interface UserRequiredDoc {
	requiredDocumentId: string;
	documentId: string;
	title: string;
	emoji: string | null;
	note: string | null;
	dueDate: Date | null;
	completed: boolean;
	completedAt: Date | null;
}

export interface UserRequiredReading {
	items: UserRequiredDoc[];
	total: number;
	completed: number;
	open: number;
	overdue: number;
}

/**
 * The full required-reading list FOR A USER (powers the "My required reading"
 * view) — every in-scope, readable required document with its completion status,
 * plus summary counts. Like {@link getOpenRequiredDocuments} but includes
 * already-completed items so the UI can show progress (n/m) and filter by status.
 *
 * `nowMs` is injected for deterministic overdue computation/testing.
 */
export async function getUserRequiredReading(
	db: Db,
	userId: string,
	teamId: string,
	isSystemAdmin = false,
	nowMs: number = Date.now()
): Promise<UserRequiredReading> {
	const userGroups = await db
		.select({ groupId: groupMemberships.groupId })
		.from(groupMemberships)
		.where(eq(groupMemberships.userId, userId));
	const userGroupIds = new Set(userGroups.map((g) => g.groupId));

	const rows = await db
		.select({
			requiredDocumentId: requiredDocuments.id,
			documentId: requiredDocuments.documentId,
			title: documents.title,
			emoji: documents.emoji,
			note: requiredDocuments.note,
			dueDate: requiredDocuments.dueDate,
			scope: requiredDocuments.scope,
			completionId: requiredDocumentCompletions.id,
			completedAt: requiredDocumentCompletions.completedAt,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(requiredDocuments)
		.innerJoin(documents, eq(requiredDocuments.documentId, documents.id))
		.leftJoin(
			requiredDocumentCompletions,
			and(
				eq(requiredDocumentCompletions.requiredDocumentId, requiredDocuments.id),
				eq(requiredDocumentCompletions.userId, userId)
			)
		)
		.where(
			and(
				eq(requiredDocuments.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.orderBy(requiredDocuments.dueDate, requiredDocuments.createdAt);

	const groupScopedIds = rows.filter((r) => r.scope === 'group').map((r) => r.requiredDocumentId);
	const targetGroups = await getTargetGroupsBulk(db, groupScopedIds);

	const inScope = rows.filter((row) => {
		if (row.scope === 'team') return true;
		if (row.scope === 'group') {
			const targets = targetGroups.get(row.requiredDocumentId) ?? [];
			return targets.some((g) => userGroupIds.has(g.id));
		}
		return false;
	});

	const access = { userId, teamId, isSystemAdmin };
	const readable = isSystemAdmin
		? inScope
		: (
				await Promise.all(
					inScope.map(async (row) => ({
						row,
						ok: await canReadDocument(db, access, {
							id: row.documentId,
							collectionId: row.collectionId,
							createdById: row.createdById,
						}),
					}))
				)
			)
				.filter((r) => r.ok)
				.map((r) => r.row);

	const items: UserRequiredDoc[] = readable.map((row) => ({
		requiredDocumentId: row.requiredDocumentId,
		documentId: row.documentId,
		title: row.title,
		emoji: row.emoji,
		note: row.note,
		dueDate: row.dueDate,
		completed: row.completionId !== null,
		completedAt: row.completedAt ?? null,
	}));

	const completed = items.filter((i) => i.completed).length;
	const overdue = items.filter(
		(i) => !i.completed && i.dueDate !== null && i.dueDate.getTime() < nowMs
	).length;

	return {
		items,
		total: items.length,
		completed,
		open: items.length - completed,
		overdue,
	};
}

/**
 * Whether a specific document is required reading for a user, and if so whether
 * they have completed it.
 */
export async function getRequiredDocStatus(
	db: Db,
	documentId: string,
	userId: string,
	teamId: string,
	isSystemAdmin = false
): Promise<{
	isRequired: boolean;
	requiredDocumentId: string | null;
	completed: boolean;
	note: string | null;
	dueDate: Date | null;
}> {
	const notRequired = {
		isRequired: false,
		requiredDocumentId: null,
		completed: false,
		note: null,
		dueDate: null,
	};

	const [row] = await db
		.select({
			id: requiredDocuments.id,
			scope: requiredDocuments.scope,
			note: requiredDocuments.note,
			dueDate: requiredDocuments.dueDate,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(requiredDocuments)
		.innerJoin(documents, eq(requiredDocuments.documentId, documents.id))
		.where(
			and(eq(requiredDocuments.documentId, documentId), eq(requiredDocuments.teamId, teamId))
		);

	if (!row) return notRequired;

	// F2: not readable (restricted collection) → treat as not-required.
	if (
		!(await canReadDocument(
			db,
			{ userId, teamId, isSystemAdmin },
			{ id: documentId, collectionId: row.collectionId, createdById: row.createdById }
		))
	) {
		return notRequired;
	}

	const groupIds = row.scope === 'group' ? await getTargetGroupIds(db, row.id) : [];
	if (!(await isUserInScope(db, row.scope, groupIds, userId))) {
		return notRequired;
	}

	const [completion] = await db
		.select({ id: requiredDocumentCompletions.id })
		.from(requiredDocumentCompletions)
		.where(
			and(
				eq(requiredDocumentCompletions.requiredDocumentId, row.id),
				eq(requiredDocumentCompletions.userId, userId)
			)
		);

	return {
		isRequired: true,
		requiredDocumentId: row.id,
		completed: !!completion,
		note: row.note,
		dueDate: row.dueDate,
	};
}

export interface RequiredDocAssignment {
	requiredDocumentId: string;
	scope: string;
	/** Target groups when scope='group' (empty for team-scope). */
	groups: Array<{ id: string; name: string }>;
	dueDate: Date | null;
	note: string | null;
}

/**
 * The required-reading assignment for a document (regardless of who is viewing),
 * or null if it isn't required reading. Powers the admin-facing "Required reading
 * for X" indicator — visible to the assigner even when they are not themselves in
 * scope. Distinct from `getRequiredDocStatus` ("must *this user* read it").
 */
export async function getRequiredDocAssignment(
	db: Db,
	documentId: string,
	teamId: string
): Promise<RequiredDocAssignment | null> {
	const [row] = await db
		.select({
			requiredDocumentId: requiredDocuments.id,
			scope: requiredDocuments.scope,
			dueDate: requiredDocuments.dueDate,
			note: requiredDocuments.note,
		})
		.from(requiredDocuments)
		.where(
			and(eq(requiredDocuments.documentId, documentId), eq(requiredDocuments.teamId, teamId))
		)
		.limit(1);

	if (!row) return null;

	const targetGroups =
		row.scope === 'group' ? await getTargetGroupsBulk(db, [row.requiredDocumentId]) : null;

	return {
		requiredDocumentId: row.requiredDocumentId,
		scope: row.scope,
		groups: targetGroups?.get(row.requiredDocumentId) ?? [],
		dueDate: row.dueDate,
		note: row.note,
	};
}

// ─── Admin queries ──────────────────────────────────────────────────────────

export interface AdminRequiredDoc {
	id: string;
	documentId: string;
	title: string;
	emoji: string | null;
	scope: string;
	/** Target groups when scope='group'. */
	groups: Array<{ id: string; name: string }>;
	dueDate: Date | null;
	note: string | null;
	createdAt: Date;
	completedCount: number;
	totalAffected: number;
}

/**
 * Required documents for the admin dashboard, with completion + affected counts.
 *
 * Set-based (no N+1): a fixed handful of aggregate queries regardless of how many
 * required documents exist. Both `totalAffected` and `completedCount` are
 * **scope-cut** to the current audience — for group-scoped docs only users
 * currently in a target group count, so a completion by someone who has since
 * left the group no longer inflates the quota.
 */
export async function getAdminRequiredDocuments(
	db: Db,
	teamId: string
): Promise<AdminRequiredDoc[]> {
	const rows = await db
		.select({
			id: requiredDocuments.id,
			documentId: requiredDocuments.documentId,
			title: documents.title,
			emoji: documents.emoji,
			scope: requiredDocuments.scope,
			dueDate: requiredDocuments.dueDate,
			note: requiredDocuments.note,
			createdAt: requiredDocuments.createdAt,
		})
		.from(requiredDocuments)
		.innerJoin(documents, eq(requiredDocuments.documentId, documents.id))
		.where(eq(requiredDocuments.teamId, teamId))
		.orderBy(desc(requiredDocuments.createdAt));

	if (rows.length === 0) return [];

	const ids = rows.map((r) => r.id);
	const teamDocIds = rows.filter((r) => r.scope === 'team').map((r) => r.id);
	const groupDocIds = rows.filter((r) => r.scope === 'group').map((r) => r.id);

	const targetGroups = await getTargetGroupsBulk(db, ids);

	// Affected — team scope: one active-team headcount shared by all team docs.
	let teamUserCount = 0;
	if (teamDocIds.length > 0) {
		const [c] = await db
			.select({ n: count() })
			.from(users)
			.where(and(eq(users.teamId, teamId), isNull(users.suspendedAt)));
		teamUserCount = Number(c?.n ?? 0);
	}

	// Affected — group scope: distinct active members of any target group, per doc.
	const groupAffected = new Map<string, number>();
	if (groupDocIds.length > 0) {
		const aRows = await db
			.select({
				rid: requiredDocumentGroups.requiredDocumentId,
				n: countDistinct(groupMemberships.userId),
			})
			.from(requiredDocumentGroups)
			.innerJoin(
				groupMemberships,
				eq(groupMemberships.groupId, requiredDocumentGroups.groupId)
			)
			.innerJoin(users, eq(users.id, groupMemberships.userId))
			.where(
				and(
					inArray(requiredDocumentGroups.requiredDocumentId, groupDocIds),
					eq(users.teamId, teamId),
					isNull(users.suspendedAt)
				)
			)
			.groupBy(requiredDocumentGroups.requiredDocumentId);
		for (const r of aRows) groupAffected.set(r.rid, Number(r.n));
	}

	// Completed (scope-cut) — team docs: completions by active team members.
	const completedMap = new Map<string, number>();
	if (teamDocIds.length > 0) {
		const cRows = await db
			.select({
				rid: requiredDocumentCompletions.requiredDocumentId,
				n: countDistinct(requiredDocumentCompletions.userId),
			})
			.from(requiredDocumentCompletions)
			.innerJoin(users, eq(users.id, requiredDocumentCompletions.userId))
			.where(
				and(
					inArray(requiredDocumentCompletions.requiredDocumentId, teamDocIds),
					eq(users.teamId, teamId),
					isNull(users.suspendedAt)
				)
			)
			.groupBy(requiredDocumentCompletions.requiredDocumentId);
		for (const r of cRows) completedMap.set(r.rid, Number(r.n));
	}

	// Completed (scope-cut) — group docs: completions by users CURRENTLY in a target group.
	if (groupDocIds.length > 0) {
		const cgRows = await db
			.select({
				rid: requiredDocumentCompletions.requiredDocumentId,
				n: countDistinct(requiredDocumentCompletions.userId),
			})
			.from(requiredDocumentCompletions)
			.innerJoin(
				requiredDocumentGroups,
				eq(
					requiredDocumentGroups.requiredDocumentId,
					requiredDocumentCompletions.requiredDocumentId
				)
			)
			.innerJoin(
				groupMemberships,
				and(
					eq(groupMemberships.groupId, requiredDocumentGroups.groupId),
					eq(groupMemberships.userId, requiredDocumentCompletions.userId)
				)
			)
			.innerJoin(users, eq(users.id, requiredDocumentCompletions.userId))
			.where(
				and(
					inArray(requiredDocumentCompletions.requiredDocumentId, groupDocIds),
					eq(users.teamId, teamId),
					isNull(users.suspendedAt)
				)
			)
			.groupBy(requiredDocumentCompletions.requiredDocumentId);
		for (const r of cgRows) completedMap.set(r.rid, Number(r.n));
	}

	return rows.map((row) => ({
		...row,
		groups: targetGroups.get(row.id) ?? [],
		completedCount: completedMap.get(row.id) ?? 0,
		totalAffected: row.scope === 'team' ? teamUserCount : (groupAffected.get(row.id) ?? 0),
	}));
}

/**
 * Detail view: all affected users and their completion status for one required document.
 */
export async function getRequiredDocUserStatus(
	db: Db,
	requiredDocId: string,
	teamId: string
): Promise<
	Array<{
		userId: string;
		name: string;
		email: string;
		completed: boolean;
		completedAt: Date | null;
	}>
> {
	const [reqDoc] = await db
		.select({ scope: requiredDocuments.scope })
		.from(requiredDocuments)
		.where(and(eq(requiredDocuments.id, requiredDocId), eq(requiredDocuments.teamId, teamId)));

	if (!reqDoc) return [];

	const groupIds = reqDoc.scope === 'group' ? await getTargetGroupIds(db, requiredDocId) : [];
	const affectedIds = await getAffectedUserIds(db, teamId, reqDoc.scope, groupIds);
	if (affectedIds.length === 0) return [];

	const completions = await db
		.select({
			userId: requiredDocumentCompletions.userId,
			completedAt: requiredDocumentCompletions.completedAt,
		})
		.from(requiredDocumentCompletions)
		.where(eq(requiredDocumentCompletions.requiredDocumentId, requiredDocId));
	const completionMap = new Map(completions.map((c) => [c.userId, c.completedAt]));

	const affectedUsers = await db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(sql`${users.id} = ANY(${affectedIds})`);

	return affectedUsers.map((u) => ({
		userId: u.id,
		name: u.name,
		email: u.email,
		completed: completionMap.has(u.id),
		completedAt: completionMap.get(u.id) ?? null,
	}));
}

// ─── Admin user-view (per-person progress) ───────────────────────────────────

export type UserProgressStatus = 'all' | 'complete' | 'incomplete' | 'overdue';

export interface AdminUserProgressOptions {
	/** Substring match against name OR email (case-insensitive). */
	search?: string;
	/** Restrict to members of this group. */
	groupId?: string;
	/** Post-aggregation status filter. */
	status?: UserProgressStatus;
	/** 1-based page. */
	page?: number;
	pageSize?: number;
	/** Injected clock for deterministic overdue computation/testing. */
	nowMs?: number;
}

export interface AdminUserProgressRow {
	userId: string;
	name: string;
	email: string;
	/** Required documents currently in scope for this user. */
	assigned: number;
	/** In-scope required documents the user has completed (scope-cut). */
	completed: number;
	/** In-scope, incomplete, past-due required documents. */
	overdue: number;
}

export interface AdminUserProgressPage {
	rows: AdminUserProgressRow[];
	/** Total users matching search/group AND the status filter (for pagination). */
	total: number;
	page: number;
	pageSize: number;
}

/**
 * Per-person required-reading progress for the admin board ("who has read what").
 *
 * Set-based (no N+1 over users): a fixed handful of aggregate queries grouped by
 * user, computed across the search/group-filtered audience, then status-filtered
 * and paginated in memory. Sized for a single instance with up to a few thousand
 * users — the heavy work is bounded grouped queries, not per-user round-trips.
 *
 * `assigned`/`completed` are **scope-cut** to the current audience: a team-scope
 * doc counts for every active member; a group-scope doc only for users currently
 * in a target group. The per-user `overdue` loop iterates the (typically small)
 * set of past-due docs, not the user list.
 */
export async function getAdminUserProgress(
	db: Db,
	teamId: string,
	opts: AdminUserProgressOptions = {}
): Promise<AdminUserProgressPage> {
	const page = Math.max(1, opts.page ?? 1);
	const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 25));
	const status: UserProgressStatus = opts.status ?? 'all';
	const nowMs = opts.nowMs ?? Date.now();
	const search = opts.search?.trim();

	// ── Base audience: active team members, optionally search/group filtered ──
	const userFilters = [eq(users.teamId, teamId), isNull(users.suspendedAt)];
	if (search) {
		const like = `%${search}%`;
		userFilters.push(or(ilike(users.name, like), ilike(users.email, like))!);
	}

	let baseUsers: Array<{ id: string; name: string; email: string }>;
	if (opts.groupId) {
		baseUsers = await db
			.selectDistinct({ id: users.id, name: users.name, email: users.email })
			.from(users)
			.innerJoin(groupMemberships, eq(groupMemberships.userId, users.id))
			.where(and(...userFilters, eq(groupMemberships.groupId, opts.groupId)))
			.orderBy(asc(users.name));
	} else {
		baseUsers = await db
			.select({ id: users.id, name: users.name, email: users.email })
			.from(users)
			.where(and(...userFilters))
			.orderBy(asc(users.name));
	}

	if (baseUsers.length === 0) {
		return { rows: [], total: 0, page, pageSize };
	}
	const userIds = baseUsers.map((u) => u.id);

	// ── Required docs in this team (small set) ──
	const reqRows = await db
		.select({
			id: requiredDocuments.id,
			scope: requiredDocuments.scope,
			dueDate: requiredDocuments.dueDate,
		})
		.from(requiredDocuments)
		.where(eq(requiredDocuments.teamId, teamId));

	const teamDocIds = reqRows.filter((r) => r.scope === 'team').map((r) => r.id);
	const groupDocIds = reqRows.filter((r) => r.scope === 'group').map((r) => r.id);
	const teamAssigned = teamDocIds.length; // every active member is assigned every team doc

	// ── assigned (group scope): distinct group docs per user via their memberships ──
	const groupAssigned = new Map<string, number>();
	if (groupDocIds.length > 0) {
		const rows = await db
			.select({
				userId: groupMemberships.userId,
				n: countDistinct(requiredDocumentGroups.requiredDocumentId),
			})
			.from(groupMemberships)
			.innerJoin(
				requiredDocumentGroups,
				eq(requiredDocumentGroups.groupId, groupMemberships.groupId)
			)
			.where(
				and(
					inArray(groupMemberships.userId, userIds),
					inArray(requiredDocumentGroups.requiredDocumentId, groupDocIds)
				)
			)
			.groupBy(groupMemberships.userId);
		for (const r of rows) groupAssigned.set(r.userId, Number(r.n));
	}

	// ── completed (team scope): distinct team docs each user completed ──
	const completed = new Map<string, number>();
	if (teamDocIds.length > 0) {
		const rows = await db
			.select({
				userId: requiredDocumentCompletions.userId,
				n: countDistinct(requiredDocumentCompletions.requiredDocumentId),
			})
			.from(requiredDocumentCompletions)
			.where(
				and(
					inArray(requiredDocumentCompletions.userId, userIds),
					inArray(requiredDocumentCompletions.requiredDocumentId, teamDocIds)
				)
			)
			.groupBy(requiredDocumentCompletions.userId);
		for (const r of rows) completed.set(r.userId, Number(r.n));
	}

	// ── completed (group scope, scope-cut): only completions by users STILL in a target group ──
	if (groupDocIds.length > 0) {
		const rows = await db
			.select({
				userId: requiredDocumentCompletions.userId,
				n: countDistinct(requiredDocumentCompletions.requiredDocumentId),
			})
			.from(requiredDocumentCompletions)
			.innerJoin(
				requiredDocumentGroups,
				eq(
					requiredDocumentGroups.requiredDocumentId,
					requiredDocumentCompletions.requiredDocumentId
				)
			)
			.innerJoin(
				groupMemberships,
				and(
					eq(groupMemberships.groupId, requiredDocumentGroups.groupId),
					eq(groupMemberships.userId, requiredDocumentCompletions.userId)
				)
			)
			.where(
				and(
					inArray(requiredDocumentCompletions.userId, userIds),
					inArray(requiredDocumentCompletions.requiredDocumentId, groupDocIds)
				)
			)
			.groupBy(requiredDocumentCompletions.userId);
		for (const r of rows) completed.set(r.userId, (completed.get(r.userId) ?? 0) + Number(r.n));
	}

	// ── overdue per user: iterate the (small) set of past-due docs, not users ──
	const overdue = new Map<string, number>();
	const baseSet = new Set(userIds);
	const overdueDocs = reqRows.filter((r) => r.dueDate !== null && r.dueDate.getTime() < nowMs);
	for (const doc of overdueDocs) {
		const groupIds = doc.scope === 'group' ? await getTargetGroupIds(db, doc.id) : [];
		const affected = (await getAffectedUserIds(db, teamId, doc.scope, groupIds)).filter((id) =>
			baseSet.has(id)
		);
		if (affected.length === 0) continue;
		const completers = await db
			.select({ userId: requiredDocumentCompletions.userId })
			.from(requiredDocumentCompletions)
			.where(
				and(
					eq(requiredDocumentCompletions.requiredDocumentId, doc.id),
					inArray(requiredDocumentCompletions.userId, affected)
				)
			);
		const done = new Set(completers.map((c) => c.userId));
		for (const uid of affected) {
			if (!done.has(uid)) overdue.set(uid, (overdue.get(uid) ?? 0) + 1);
		}
	}

	// ── Assemble + status-filter + paginate ──
	const all: AdminUserProgressRow[] = baseUsers.map((u) => {
		const assigned = teamAssigned + (groupAssigned.get(u.id) ?? 0);
		const done = Math.min(completed.get(u.id) ?? 0, assigned);
		return {
			userId: u.id,
			name: u.name,
			email: u.email,
			assigned,
			completed: done,
			overdue: overdue.get(u.id) ?? 0,
		};
	});

	const filtered = all.filter((r) => {
		if (status === 'complete') return r.assigned > 0 && r.completed >= r.assigned;
		if (status === 'incomplete') return r.assigned > 0 && r.completed < r.assigned;
		if (status === 'overdue') return r.overdue > 0;
		return true;
	});

	const start = (page - 1) * pageSize;
	return {
		rows: filtered.slice(start, start + pageSize),
		total: filtered.length,
		page,
		pageSize,
	};
}

// ─── Notification helper ────────────────────────────────────────────────────

export async function notifyAffectedUsers(
	db: Db,
	reqDoc: typeof requiredDocuments.$inferSelect,
	docTitle: string,
	actorId: string
): Promise<void> {
	const groupIds = reqDoc.scope === 'group' ? await getTargetGroupIds(db, reqDoc.id) : [];
	const affectedIds = await getAffectedUserIds(db, reqDoc.teamId, reqDoc.scope, groupIds);

	// Don't notify the admin who created it
	const toNotify = affectedIds.filter((id) => id !== actorId);
	if (toNotify.length === 0) return;

	const rows = toNotify.map((userId) => ({
		userId,
		teamId: reqDoc.teamId,
		type: 'required_document_assigned' as const,
		entityId: reqDoc.documentId,
		entityType: 'document',
		actorId,
		body: `"${docTitle}" was marked as required reading.`,
		url: `/doc/${reqDoc.documentId}`,
	}));

	try {
		await notificationRepository.insert(db, rows);
	} catch (err) {
		logger.error('notifyAffectedUsers failed', {
			requiredDocumentId: reqDoc.id,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
