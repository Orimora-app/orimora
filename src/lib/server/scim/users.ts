import { and, eq, ilike, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { users, groups, groupMemberships } from '#lib/server/db/schema/index.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';
import { createTeamAccount } from '#lib/server/auth/account-creation.ts';
import {
	unsuspendUser,
	revokeUserCredentials,
	teamWouldLoseLastAdmin,
} from '#lib/server/services/users.ts';
import { terminateUserCollabConnections } from '#lib/server/collaboration/connection-registry.ts';
import { scimBaseUrl } from './discovery';
import { SCIM_USER_SCHEMA, ScimError } from './http';
import { userRepository } from '#lib/server/repositories/userRepository.ts';

/**
 * SCIM User provisioning (E2.3 stage b), scoped to one team.
 *
 * Maps the SCIM User resource onto the existing `users` row + group membership.
 * `active` ⇔ `suspendedAt IS NULL`. Deactivation is non-destructive (suspend),
 * never a hard delete. New users default to the **Viewers** system group
 * (principle of least privilege); richer membership comes via SCIM Groups.
 */

interface UserRow {
	id: string;
	email: string;
	name: string;
	externalId: string | null;
	suspendedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
}

const userColumns = {
	id: users.id,
	email: users.email,
	name: users.name,
	externalId: users.externalId,
	suspendedAt: users.suspendedAt,
	createdAt: users.createdAt,
	updatedAt: users.updatedAt,
};

/** ETag/version derived from the row's last modification. */
export function userVersion(row: UserRow): string {
	return `W/"${row.updatedAt.getTime()}"`;
}

/** Serializes a user row to a SCIM User resource. */
export function serializeUser(row: UserRow): Record<string, unknown> {
	return {
		schemas: [SCIM_USER_SCHEMA],
		id: row.id,
		externalId: row.externalId ?? undefined,
		userName: row.email,
		displayName: row.name || undefined,
		name: row.name ? { formatted: row.name } : undefined,
		emails: [{ value: row.email, primary: true }],
		active: row.suspendedAt === null,
		meta: {
			resourceType: 'User',
			created: row.createdAt.toISOString(),
			lastModified: row.updatedAt.toISOString(),
			location: `${scimBaseUrl()}/Users/${row.id}`,
			version: userVersion(row),
		},
	};
}

// --- input mapping ---------------------------------------------------------

export interface ScimUserInput {
	userName?: string;
	externalId?: string;
	displayName?: string;
	name?: { givenName?: string; familyName?: string; formatted?: string };
	emails?: Array<{ value?: string; primary?: boolean }>;
	active?: boolean;
}

/** Email from `userName` or the primary/first `emails` entry. */
export function mapEmail(input: ScimUserInput): string | null {
	if (input.userName && input.userName.includes('@')) return normalizeEmail(input.userName);
	const primary = input.emails?.find((e) => e.primary) ?? input.emails?.[0];
	const v = primary?.value;
	return v ? normalizeEmail(v) : null;
}

/** Display name from `displayName`, `name.formatted`, or given+family. */
export function mapName(input: ScimUserInput): string | undefined {
	if (input.displayName?.trim()) return input.displayName.trim();
	if (input.name?.formatted?.trim()) return input.name.formatted.trim();
	const parts = [input.name?.givenName, input.name?.familyName].filter(Boolean);
	return parts.length ? parts.join(' ') : undefined;
}

// --- filtering -------------------------------------------------------------

export class ScimFilterError extends Error {}

/** Maps a SCIM attribute name to its DB column (only filterable ones). */
const FILTERABLE: Record<string, AnyPgColumn | undefined> = {
	username: users.email,
	email: users.email,
	'emails.value': users.email,
	externalid: users.externalId,
};

/**
 * Parses a minimal SCIM filter (`attr op "value"`, ops `eq`/`co`/`sw`) into a
 * Drizzle condition. Unsupported syntax throws `ScimFilterError` → `400`.
 */
export function parseUserFilter(filter: string) {
	const m = filter.trim().match(/^(\S+)\s+(eq|co|sw)\s+"([^"]*)"$/i);
	if (!m) throw new ScimFilterError(`Unsupported filter: ${filter}`);
	const [, rawAttr, rawOp, value] = m;
	const col = FILTERABLE[rawAttr!.toLowerCase()];
	if (!col) throw new ScimFilterError(`Unsupported filter attribute: ${rawAttr}`);
	const op = rawOp!.toLowerCase();
	const v = value!.toLowerCase();
	if (op === 'eq') return eq(sql`lower(${col})`, v);
	if (op === 'co') return ilike(col, `%${v}%`);
	return ilike(col, `${v}%`); // sw
}

// --- queries ---------------------------------------------------------------

export async function listUsers(
	db: Db,
	teamId: string,
	opts: { filter?: string | null; offset: number; limit: number }
): Promise<{ rows: UserRow[]; total: number }> {
	const conds = [eq(users.teamId, teamId)];
	if (opts.filter) conds.push(parseUserFilter(opts.filter));
	const where = and(...conds);

	const [{ count } = { count: 0 }] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(users)
		.where(where);
	const rows = await db
		.select(userColumns)
		.from(users)
		.where(where)
		.orderBy(users.createdAt)
		.limit(opts.limit)
		.offset(opts.offset);
	return { rows, total: count };
}

export async function getUser(db: Db, teamId: string, id: string): Promise<UserRow | null> {
	const [row] = await db
		.select(userColumns)
		.from(users)
		.where(and(eq(users.id, id), eq(users.teamId, teamId)))
		.limit(1);
	return row ?? null;
}

async function viewersGroupId(db: Db, teamId: string): Promise<string | null> {
	const [g] = await db
		.select({ id: groups.id })
		.from(groups)
		.where(
			and(eq(groups.teamId, teamId), eq(groups.isSystem, true), eq(groups.name, 'Viewers'))
		)
		.limit(1);
	return g?.id ?? null;
}

/**
 * Idempotent create: an existing user with the same `externalId` (then email)
 * in the team is updated in place rather than duplicated. New users are added to
 * the Viewers system group.
 */
export async function provisionUser(
	db: Db,
	teamId: string,
	input: ScimUserInput
): Promise<{ row: UserRow; created: boolean }> {
	const email = mapEmail(input);
	if (!email) throw new ScimFilterError('userName or a primary email is required');
	const name = mapName(input) ?? email.split('@')[0]!;
	const externalId = input.externalId?.trim() || null;

	// Match an existing user by externalId first, then by email (within the team).
	let existing: UserRow | null = null;
	if (externalId) {
		const [byExt] = await db
			.select(userColumns)
			.from(users)
			.where(and(eq(users.teamId, teamId), eq(users.externalId, externalId)))
			.limit(1);
		existing = byExt ?? null;
	}
	if (!existing) {
		const [byEmail] = await db
			.select(userColumns)
			.from(users)
			.where(and(eq(users.teamId, teamId), eq(sql`lower(${users.email})`, email)))
			.limit(1);
		existing = byEmail ?? null;
	}

	if (existing) {
		// TA-01: route active/attribute changes for an existing user through the
		// single guarded transition path (updateUserAttributes) so re-provisioning
		// can't bypass the last-admin guard (A3-M-10) or skip credential revocation
		// (A3-M-13) / collab termination (A3-M-12) on deactivation.
		const row = await updateUserAttributes(db, teamId, existing.id, {
			name,
			externalId: externalId ?? existing.externalId,
			active: input.active === false ? false : true,
		});
		return { row: row!, created: false };
	}

	const id = await createTeamAccount(db, {
		email,
		name,
		teamId,
		externalId,
		suspendedAt: input.active === false ? new Date() : null,
	});
	const [row] = await db.select(userColumns).from(users).where(eq(users.id, id)).limit(1);
	const gid = await viewersGroupId(db, teamId);
	if (gid) {
		await db
			.insert(groupMemberships)
			.values({ groupId: gid, userId: row!.id })
			.onConflictDoNothing();
	}
	return { row: row!, created: true };
}

/**
 * Deactivate (suspend) — non-destructive; no human actor for SCIM. Delegates to
 * the single guarded transition path (updateUserAttributes) so DELETE behaves
 * exactly like PUT/PATCH `active:false` (TA-01): same last-admin guard, the same
 * credential revocation and collab termination.
 */
export async function deactivateUser(db: Db, teamId: string, id: string): Promise<UserRow | null> {
	return updateUserAttributes(db, teamId, id, { active: false });
}

export async function reactivateUser(db: Db, teamId: string, id: string): Promise<UserRow | null> {
	await unsuspendUser(db, id, teamId);
	return getUser(db, teamId, id);
}

export interface ScimPatchOp {
	op?: string;
	path?: string;
	value?: unknown;
}

/**
 * Maps a SCIM PATCH `Operations` array onto our whitelisted change set
 * (`active`, name/displayName, externalId). Unknown paths are ignored — we never
 * run an arbitrary path engine (RFC 6902/SCIM path parsing is bug-prone).
 */
export function mapPatchToChanges(operations: ScimPatchOp[]): {
	name?: string;
	externalId?: string | null;
	active?: boolean;
} {
	const changes: { name?: string; externalId?: string | null; active?: boolean } = {};
	for (const op of operations) {
		const action = (op.op ?? '').toLowerCase();
		if (action !== 'replace' && action !== 'add') continue;
		const path = op.path?.toLowerCase();
		if (path === 'active') {
			changes.active = coerceBool(op.value);
		} else if (path === 'displayname' || path === 'name.formatted') {
			if (typeof op.value === 'string') changes.name = op.value.trim();
		} else if (path === 'externalid') {
			changes.externalId = typeof op.value === 'string' ? op.value.trim() : null;
		} else if (!path && op.value && typeof op.value === 'object') {
			// Pathless replace: a partial resource object.
			const v = op.value as Record<string, unknown>;
			if ('active' in v) changes.active = coerceBool(v.active);
			if (typeof v.displayName === 'string') changes.name = v.displayName.trim();
			if (typeof v.externalId === 'string') changes.externalId = v.externalId.trim();
		}
	}
	return changes;
}

function coerceBool(v: unknown): boolean {
	if (typeof v === 'boolean') return v;
	if (typeof v === 'string') return v.toLowerCase() === 'true';
	return Boolean(v);
}

/** Applies SCIM attribute changes (PUT replace or PATCH-mapped) to a user. */
export async function updateUserAttributes(
	db: Db,
	teamId: string,
	id: string,
	changes: { name?: string; externalId?: string | null; active?: boolean }
): Promise<UserRow | null> {
	// TA-01: the SINGLE guarded path for any active⇔suspended transition. Every
	// SCIM verb that can flip `active` (PUT, PATCH, DELETE via deactivateUser, and
	// the provision upsert) routes through here, so the last-admin lockout guard,
	// credential revocation and collab termination can never be bypassed by
	// picking a different verb.
	const current = await getUser(db, teamId, id);
	if (!current) return null;
	const goingInactive = changes.active === false && current.suspendedAt === null;

	const patch: Partial<typeof users.$inferInsert> = {};
	if (changes.name !== undefined) patch.name = changes.name;
	if (changes.externalId !== undefined) patch.externalId = changes.externalId;
	if (changes.active !== undefined)
		patch.suspendedAt = changes.active ? null : (current.suspendedAt ?? new Date());
	if (Object.keys(patch).length === 0) return current; // attribute-only no-op

	const row = await db.transaction(async (tx) => {
		// A3-M-10: never let the last admin be deactivated (tenant lockout). This
		// guard previously lived only on the DELETE path; PUT/PATCH active:false —
		// the canonical Okta/Entra deprovisioning op — bypassed it (TA-01).
		if (goingInactive && (await teamWouldLoseLastAdmin(tx, teamId, id))) {
			throw new ScimError(409, 'Cannot deactivate the last admin of the team', 'mutability');
		}
		const [updated] = await userRepository
			.update(tx, { id, teamId }, patch)
			.returning(userColumns);
		if (!updated) return null;
		// A3-M-13: deactivation is off-boarding — revoke all credentials, not just
		// flip the flag, so the suspended user can't keep using live sessions/keys.
		if (goingInactive) await revokeUserCredentials(tx, id);
		return updated;
	});
	// A3-M-12: post-commit, force-close the user's live collab sockets.
	if (row && goingInactive) terminateUserCollabConnections(id);
	return row;
}
