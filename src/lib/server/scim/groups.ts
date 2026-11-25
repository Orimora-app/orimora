import { and, eq, ilike, sql } from 'drizzle-orm';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { groups } from '#lib/server/db/schema/index.ts';
import {
	addGroupMember,
	removeGroupMember,
	deleteGroup,
	listGroupMembers,
	groupCarriesPrivilegedCapability,
} from '#lib/server/services/groups.ts';
import { scimBaseUrl } from './discovery';
import { SCIM_GROUP_SCHEMA, ScimError } from './http';

/**
 * SCIM Group provisioning (E2.3 stage c), scoped to one team.
 *
 * Operates only on **custom** groups (`isSystem=false`). The 4 system groups
 * (Admins/Editors/Members/Viewers) are read-only over SCIM: an IdP cannot rename,
 * delete or be the authority for them. Member removal honours the team's
 * last-admin lockout guard.
 */

interface GroupRow {
	id: string;
	displayName: string;
	externalId: string | null;
	isSystem: boolean;
	createdAt: Date;
	updatedAt: Date;
}

const groupColumns = {
	id: groups.id,
	displayName: groups.name,
	externalId: groups.externalId,
	isSystem: groups.isSystem,
	createdAt: groups.createdAt,
	updatedAt: groups.updatedAt,
};

export function groupVersion(row: GroupRow): string {
	return `W/"${row.updatedAt.getTime()}"`;
}

export async function serializeGroup(db: Db, row: GroupRow): Promise<Record<string, unknown>> {
	const members = await listGroupMembers(db, row.id);
	return {
		schemas: [SCIM_GROUP_SCHEMA],
		id: row.id,
		externalId: row.externalId ?? undefined,
		displayName: row.displayName,
		members: members.map((m) => ({ value: m.userId, display: m.userName })),
		meta: {
			resourceType: 'Group',
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${scimBaseUrl()}/Groups/${row.id}`,
			version: groupVersion(row),
		},
	};
}

export interface ScimGroupInput {
	displayName?: string;
	externalId?: string;
	members?: Array<{ value?: string }>;
}

function parseGroupFilter(filter: string) {
	const m = filter.trim().match(/^(\S+)\s+(eq|co|sw)\s+"([^"]*)"$/i);
	if (!m) throw new ScimError(400, `Unsupported filter: ${filter}`, 'invalidFilter');
	const [, rawAttr, rawOp, value] = m;
	const attr = rawAttr!.toLowerCase();
	const col =
		attr === 'displayname' ? groups.name : attr === 'externalid' ? groups.externalId : null;
	if (!col) throw new ScimError(400, `Unsupported filter attribute: ${rawAttr}`, 'invalidFilter');
	const op = rawOp!.toLowerCase();
	const v = value!;
	if (op === 'eq') return eq(col, v);
	if (op === 'co') return ilike(col, `%${v}%`);
	return ilike(col, `${v}%`);
}

export async function listGroupsScim(
	db: Db,
	teamId: string,
	opts: { filter?: string | null; offset: number; limit: number }
): Promise<{ rows: GroupRow[]; total: number }> {
	const conds = [eq(groups.teamId, teamId)];
	if (opts.filter) conds.push(parseGroupFilter(opts.filter));
	const where = and(...conds);
	const [{ count } = { count: 0 }] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(groups)
		.where(where);
	const rows = await db
		.select(groupColumns)
		.from(groups)
		.where(where)
		.orderBy(groups.name)
		.limit(opts.limit)
		.offset(opts.offset);
	return { rows, total: count };
}

export async function getGroupRow(db: Db, teamId: string, id: string): Promise<GroupRow | null> {
	const [row] = await db
		.select(groupColumns)
		.from(groups)
		.where(and(eq(groups.id, id), eq(groups.teamId, teamId)))
		.limit(1);
	return row ?? null;
}

/** Loads a group and asserts it is a mutable (non-system) group of the team. */
async function requireCustomGroup(db: Db, teamId: string, id: string): Promise<GroupRow> {
	const row = await getGroupRow(db, teamId, id);
	if (!row) throw new ScimError(404, 'Group not found');
	if (row.isSystem) {
		throw new ScimError(403, 'System groups are read-only over SCIM', 'mutability');
	}
	return row;
}

/** Idempotent create of a custom group (matched on externalId). */
export async function createGroupScim(
	db: Db,
	teamId: string,
	input: ScimGroupInput
): Promise<{ row: GroupRow; created: boolean }> {
	const displayName = input.displayName?.trim();
	if (!displayName) throw new ScimError(400, 'displayName is required', 'invalidValue');
	const externalId = input.externalId?.trim() || null;

	let existing: GroupRow | null = null;
	if (externalId) {
		const [row] = await db
			.select(groupColumns)
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.externalId, externalId)))
			.limit(1);
		existing = row ?? null;
	}

	let target: GroupRow;
	let created: boolean;
	if (existing) {
		if (existing.isSystem)
			throw new ScimError(409, 'Conflicts with a system group', 'uniqueness');
		const [row] = await db
			.update(groups)
			.set({ name: displayName, updatedAt: new Date() })
			.where(eq(groups.id, existing.id))
			.returning(groupColumns);
		target = row!;
		created = false;
	} else {
		const [row] = await db
			.insert(groups)
			.values({ teamId, name: displayName, isSystem: false, externalId, createdById: null })
			.returning(groupColumns);
		target = row!;
		created = true;
	}

	for (const m of input.members ?? []) {
		if (m.value) await addGroupMember(db, target.id, m.value);
	}
	return { row: target, created };
}

/** Renames a custom group's displayName. */
export async function renameGroupScim(
	db: Db,
	teamId: string,
	id: string,
	displayName: string
): Promise<GroupRow> {
	await requireCustomGroup(db, teamId, id);
	const [row] = await db
		.update(groups)
		.set({ name: displayName, updatedAt: new Date() })
		.where(and(eq(groups.id, id), eq(groups.teamId, teamId)))
		.returning(groupColumns);
	return row!;
}

async function memberIds(db: Db, groupId: string): Promise<Set<string>> {
	const members = await listGroupMembers(db, groupId);
	return new Set(members.map((m) => m.userId));
}

/** Removes a member, mapping the last-admin guard to a SCIM 409. */
async function removeOrThrow(
	db: Db,
	teamId: string,
	groupId: string,
	userId: string
): Promise<void> {
	const res = await removeGroupMember(db, groupId, userId, teamId);
	if (!res.success && res.reason === 'last_admin') {
		throw new ScimError(409, 'Cannot remove the last admin from the team', 'mutability');
	}
}

/**
 * Applies SCIM PATCH member operations to a custom group. Supports `add` /
 * `remove` / `replace` on `members` and `replace` of `displayName`.
 */
export async function patchGroupScim(
	db: Db,
	teamId: string,
	id: string,
	operations: Array<{ op?: string; path?: string; value?: unknown }>
): Promise<GroupRow> {
	const group = await requireCustomGroup(db, teamId, id);

	// A3-H-6: SCIM has no human actor and no step-up. Refuse ADDING members to a
	// group that carries admin-equivalent capabilities (group.manage/settings.*/
	// developer.*) — provisioning must not be a silent privilege-escalation path.
	// Removal stays allowed (de-escalation / off-boarding).
	const privileged = await groupCarriesPrivilegedCapability(db, id);
	const refusePrivilegedAdd = (ids: string[]): void => {
		if (ids.length && privileged) {
			throw new ScimError(
				403,
				'Cannot add members to a privileged group via SCIM',
				'mutability'
			);
		}
	};

	const extractIds = (value: unknown): string[] => {
		if (Array.isArray(value)) {
			return value
				.map((v) =>
					typeof v === 'object' && v ? (v as { value?: string }).value : undefined
				)
				.filter((v): v is string => typeof v === 'string');
		}
		return [];
	};

	for (const op of operations) {
		const action = (op.op ?? '').toLowerCase();
		const path = op.path?.toLowerCase();

		if (path === 'displayname' && (action === 'replace' || action === 'add')) {
			if (typeof op.value === 'string')
				await renameGroupScim(db, teamId, id, op.value.trim());
			continue;
		}
		if (path !== 'members' && path !== undefined) continue;

		if (action === 'add') {
			const ids = extractIds(op.value);
			refusePrivilegedAdd(ids);
			for (const uid of ids) await addGroupMember(db, id, uid);
		} else if (action === 'remove') {
			// `remove` may target specific members (value) or clear all (no value).
			const ids = extractIds(op.value);
			const toRemove = ids.length ? ids : [...(await memberIds(db, id))];
			for (const uid of toRemove) await removeOrThrow(db, teamId, id, uid);
		} else if (action === 'replace') {
			const desired = new Set(extractIds(op.value));
			const current = await memberIds(db, id);
			refusePrivilegedAdd([...desired].filter((uid) => !current.has(uid)));
			for (const uid of current)
				if (!desired.has(uid)) await removeOrThrow(db, teamId, id, uid);
			for (const uid of desired) if (!current.has(uid)) await addGroupMember(db, id, uid);
		}
	}

	// A3-L-6: a membership change (add/remove/replace) does not touch the `groups`
	// row, so its `updatedAt`-derived ETag would stay stale — a stale If-Match
	// would then keep matching, reopening the lost-update window the ETag exists
	// to close. Bump `updatedAt` on every PATCH so the version always advances.
	await db
		.update(groups)
		.set({ updatedAt: new Date() })
		.where(and(eq(groups.id, id), eq(groups.teamId, teamId)));

	return (await getGroupRow(db, teamId, id)) ?? group;
}

/** Deletes a custom group (system groups are refused). */
export async function deleteGroupScim(db: Db, teamId: string, id: string): Promise<void> {
	await requireCustomGroup(db, teamId, id);
	await deleteGroup(db, id, teamId);
}
