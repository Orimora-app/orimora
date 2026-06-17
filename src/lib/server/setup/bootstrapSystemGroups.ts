/**
 * Idempotent bootstrap for system groups.
 *
 * Runs once per process start (called from hooks.server.ts).
 * For every team it ensures the four system groups exist with the correct
 * default capabilities. It also migrates existing users from the deprecated
 * `users.role` enum to group memberships and the `is_system_admin` flag.
 *
 * Design: additive-only — never removes capabilities that were manually
 * granted, never removes group memberships.
 */

import { eq, and, inArray } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx } from '../db';
import { teams, users, groups, groupMemberships, groupCapabilities } from '../db/schema';
import {
	SYSTEM_GROUP_NAMES,
	SYSTEM_GROUP_CAPABILITIES,
	type SystemGroupName,
} from '../policies/capabilities';
import { logger } from '../logger';

let bootstrapDone = false;

/**
 * Ensures system groups exist for all teams and that the default capability
 * sets are complete. Safe to call multiple times (idempotent).
 */
export async function bootstrapSystemGroups(db: DbOrTx): Promise<void> {
	if (bootstrapDone) return;
	bootstrapDone = true;

	try {
		const allTeams = await db.select({ id: teams.id }).from(teams);
		for (const team of allTeams) {
			await bootstrapTeam(db, team.id);
		}
		logger.info('System groups bootstrap complete', { teamCount: allTeams.length });
	} catch (err) {
		logger.error('System groups bootstrap error', { error: err });
		// Reset so it retries on the next startup rather than silently failing forever
		bootstrapDone = false;
		throw err;
	}
}

/**
 * Bootstrap a single team. Also called when a new team is created.
 */
export async function bootstrapTeamGroups(db: DbOrTx, teamId: string): Promise<void> {
	await bootstrapTeam(db, teamId);
}

async function bootstrapTeam(db: DbOrTx, teamId: string): Promise<void> {
	// Ensure system groups exist
	const systemGroupMap = await ensureSystemGroups(db, teamId);

	// Ensure default capabilities are present for each system group (additive)
	for (const name of SYSTEM_GROUP_NAMES) {
		const groupId = systemGroupMap[name];
		if (!groupId) continue;
		await ensureGroupCapabilities(db, groupId, SYSTEM_GROUP_CAPABILITIES[name] ?? []);
	}

	// Migrate existing users from deprecated role column to group memberships
	await migrateUserRoles(db, teamId, systemGroupMap);
}

/** Returns a map of system group name → group id for the team. */
async function ensureSystemGroups(
	db: DbOrTx,
	teamId: string
): Promise<Partial<Record<SystemGroupName, string>>> {
	const existing = await db
		.select({ id: groups.id, name: groups.name })
		.from(groups)
		.where(and(eq(groups.teamId, teamId), eq(groups.isSystem, true)));

	const existingByName: Partial<Record<SystemGroupName, string>> = {};
	for (const g of existing) {
		existingByName[g.name as SystemGroupName] = g.id;
	}

	for (const name of SYSTEM_GROUP_NAMES) {
		if (!existingByName[name]) {
			const created = firstRowOrThrow(
				await db
					.insert(groups)
					.values({
						teamId,
						name,
						isSystem: true,
						description: systemGroupDescription(name),
					})
					.returning({ id: groups.id }),
				'bootstrapSystemGroups:createGroup'
			);
			existingByName[name] = created.id;
		}
	}

	return existingByName;
}

/** Adds any missing capabilities to a group without removing existing ones. */
async function ensureGroupCapabilities(
	db: DbOrTx,
	groupId: string,
	expectedCaps: ReadonlyArray<string>
): Promise<void> {
	if (expectedCaps.length === 0) return;

	const existing = await db
		.select({ capability: groupCapabilities.capability })
		.from(groupCapabilities)
		.where(eq(groupCapabilities.groupId, groupId));

	const existingSet = new Set(existing.map((r) => r.capability));
	const missing = expectedCaps.filter((c) => !existingSet.has(c));

	if (missing.length > 0) {
		await db.insert(groupCapabilities).values(missing.map((c) => ({ groupId, capability: c })));
	}
}

/**
 * Migrates users whose `role` column is still set but who have no group
 * memberships yet. Idempotent — skips users already in any group.
 */
async function migrateUserRoles(
	db: DbOrTx,
	teamId: string,
	systemGroupMap: Partial<Record<SystemGroupName, string>>
): Promise<void> {
	// Fetch all non-suspended team members
	const teamUsers = await db
		.select({ id: users.id, role: users.role, isSystemAdmin: users.isSystemAdmin })
		.from(users)
		.where(eq(users.teamId, teamId));

	if (teamUsers.length === 0) return;

	const userIds = teamUsers.map((u) => u.id);

	// Find users already in at least one group (skip migration for them)
	const alreadyInGroup = await db
		.select({ userId: groupMemberships.userId })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.where(and(eq(groups.teamId, teamId), inArray(groupMemberships.userId, userIds)));

	const alreadyMigratedSet = new Set(alreadyInGroup.map((r) => r.userId));

	const toMigrate = teamUsers.filter((u) => !alreadyMigratedSet.has(u.id));
	if (toMigrate.length === 0) return;

	// Group users by legacy role and insert memberships. Three cases:
	//   - `admin`/`viewer`/`member` (the original enum) → mapped to the
	//     matching system group; legacy admins also receive the
	//     `is_system_admin` backstop flag.
	//   - `null` (ADR 0004 Phase 1.3+) → SHOULD never reach this code path
	//     because new users get their group memberships at creation time.
	//     Seeing one here means either (a) a manual DB intervention,
	//     (b) a creation flow that failed mid-transaction, or (c) a
	//     pre-existing user retroactively set to NULL. We log a loud
	//     warning so operators can investigate, and fall back to
	//     `Viewers` — the principle-of-least-privilege default. Mapping
	//     to `Members` (the previous silent default via the nested
	//     ternary) would accidentally grant write access to a user with
	//     an unknown intended role.
	const inserts: Array<{ groupId: string; userId: string }> = [];
	const adminIds: string[] = [];

	for (const u of toMigrate) {
		let targetGroupName: SystemGroupName;
		if (u.role === 'admin') {
			targetGroupName = 'Admins';
		} else if (u.role === 'viewer') {
			targetGroupName = 'Viewers';
		} else if (u.role === 'member') {
			targetGroupName = 'Members';
		} else {
			logger.warn(
				'bootstrapSystemGroups: user has NULL role and no group memberships — defaulting to Viewers (least privilege). This usually means the new (post Phase 1.3) creation flow failed to attach a group membership; review the user lifecycle.',
				{ userId: u.id, teamId }
			);
			targetGroupName = 'Viewers';
		}

		const groupId = systemGroupMap[targetGroupName];
		if (groupId) inserts.push({ groupId, userId: u.id });

		if (u.role === 'admin' && !u.isSystemAdmin) {
			adminIds.push(u.id);
		}
	}

	if (inserts.length > 0) {
		await db.insert(groupMemberships).values(inserts).onConflictDoNothing();
	}

	// Set is_system_admin flag for legacy admins that don't have it yet
	if (adminIds.length > 0) {
		await db
			.update(users)
			.set({ isSystemAdmin: true })
			.where(and(eq(users.teamId, teamId), inArray(users.id, adminIds)));
	}
}

function systemGroupDescription(name: SystemGroupName): string {
	switch (name) {
		case 'Admins':
			return 'Full access to all workspace features and settings.';
		case 'Editors':
			return 'Can create and manage content, but cannot access admin settings.';
		case 'Members':
			return 'Can create documents and use tags.';
		case 'Viewers':
			return 'Read-only access to all accessible content.';
	}
}
