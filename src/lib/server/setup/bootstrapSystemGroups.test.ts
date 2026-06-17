import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { bootstrapTeamGroups } from './bootstrapSystemGroups';
import { SYSTEM_GROUP_NAMES, SYSTEM_GROUP_CAPABILITIES } from '../policies/capabilities';
import { groups, groupMemberships, groupCapabilities, users, teams } from '../db/schema';
import { logger } from '../logger';
import { eq, and } from 'drizzle-orm';

describe('bootstrapTeamGroups() (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const suffix = 'bootstrap-' + Date.now();

		const team = takeFirst(
			await db
				.insert(teams)
				.values({ name: `Bootstrap Team ${suffix}`, slug: `bootstrap-team-${suffix}` })
				.returning(),
			'bootstrap:team'
		);
		teamId = team.id;

		// Insert a legacy 'admin' user (no group memberships yet, is_system_admin=false)
		const user = takeFirst(
			await db
				.insert(users)
				.values({
					email: `admin-${suffix}@example.com`,
					name: 'Legacy Admin',
					teamId,
					role: 'admin',
					isSystemAdmin: false,
				})
				.returning(),
			'bootstrap:legacyAdmin'
		);
		userId = user.id;

		// Member user
		await db.insert(users).values({
			email: `member-${suffix}@example.com`,
			name: 'Legacy Member',
			teamId,
			role: 'member',
		});

		// Viewer user
		await db.insert(users).values({
			email: `viewer-${suffix}@example.com`,
			name: 'Legacy Viewer',
			teamId,
			role: 'viewer',
		});
	});

	it('creates all four system groups', async () => {
		const db = getDb();
		await bootstrapTeamGroups(db, teamId);

		const systemGroups = await db
			.select({ name: groups.name, isSystem: groups.isSystem })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.isSystem, true)));

		const names = systemGroups.map((g) => g.name).sort();
		expect(names).toEqual([...SYSTEM_GROUP_NAMES].sort());
		expect(systemGroups.every((g) => g.isSystem)).toBe(true);
	});

	it('assigns default capabilities to system groups', async () => {
		const db = getDb();

		const adminsGroup = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.name, 'Admins')))
			.then((rows) => takeFirst(rows, 'bootstrap:adminsGroup#caps'));

		expect(adminsGroup).toBeDefined();

		const caps = await db
			.select({ capability: groupCapabilities.capability })
			.from(groupCapabilities)
			.where(eq(groupCapabilities.groupId, adminsGroup.id));

		const capSet = new Set(caps.map((c) => c.capability));
		expect(capSet.has('settings.team_edit')).toBe(true);
		expect(capSet.has('document.create')).toBe(true);
		expect(capSet.has('developer.webhook')).toBe(true);
	});

	it('Viewers group has no capabilities', async () => {
		const db = getDb();

		const viewersGroup = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.name, 'Viewers')))
			.then((rows) => takeFirst(rows, 'bootstrap:viewersGroup'));

		const caps = await db
			.select({ capability: groupCapabilities.capability })
			.from(groupCapabilities)
			.where(eq(groupCapabilities.groupId, viewersGroup.id));

		expect(SYSTEM_GROUP_CAPABILITIES['Viewers']).toEqual([]);
		expect(caps.length).toBe(0);
	});

	it('migrates legacy admin to Admins group and sets is_system_admin', async () => {
		const db = getDb();

		const adminsGroup = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.name, 'Admins')))
			.then((rows) => takeFirst(rows, 'bootstrap:adminsGroup#migration'));

		const membership = await db
			.select()
			.from(groupMemberships)
			.where(
				and(
					eq(groupMemberships.groupId, adminsGroup.id),
					eq(groupMemberships.userId, userId)
				)
			)
			.then((rows) => rows[0]);

		expect(membership).toBeDefined();

		const updatedUser = takeFirst(
			await db
				.select({ isSystemAdmin: users.isSystemAdmin })
				.from(users)
				.where(eq(users.id, userId)),
			'bootstrap:updatedUser'
		);

		expect(updatedUser.isSystemAdmin).toBe(true);
	});

	it('migrates legacy member to Members group', async () => {
		const db = getDb();

		const membersGroup = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.name, 'Members')))
			.then((rows) => takeFirst(rows, 'bootstrap:membersGroup'));

		const memberUser = await db
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.teamId, teamId), eq(users.role, 'member')))
			.then((rows) => takeFirst(rows, 'bootstrap:memberUser'));

		const membership = await db
			.select()
			.from(groupMemberships)
			.where(
				and(
					eq(groupMemberships.groupId, membersGroup.id),
					eq(groupMemberships.userId, memberUser.id)
				)
			)
			.then((rows) => rows[0]);

		expect(membership).toBeDefined();
	});

	it('NULL-role user (ADR 0004 post-Phase-1.3) falls back to Viewers with a warning', async () => {
		const db = getDb();
		const suffix = 'null-role-' + Date.now();

		// Fresh team within the same transaction — ROLLBACK will clean both.
		const team = takeFirst(
			await db
				.insert(teams)
				.values({ name: `Null-Role Team ${suffix}`, slug: `null-role-team-${suffix}` })
				.returning(),
			'nullRole:team'
		);

		const orphan = takeFirst(
			await db
				.insert(users)
				.values({
					email: `orphan-${suffix}@example.com`,
					name: 'Orphan User',
					teamId: team.id,
					role: null,
					isSystemAdmin: false,
				})
				.returning(),
			'nullRole:orphan'
		);

		const warnSpy = vi.spyOn(logger, 'warn');
		await bootstrapTeamGroups(db, team.id);

		const warnCalls = warnSpy.mock.calls.filter((call) =>
			String(call[0] ?? '').includes('NULL role')
		);
		expect(warnCalls.length).toBeGreaterThanOrEqual(1);
		const warnContext = warnCalls[0]?.[1] as { userId?: string; teamId?: string } | undefined;
		expect(warnContext?.userId).toBe(orphan.id);
		expect(warnContext?.teamId).toBe(team.id);
		warnSpy.mockRestore();

		const viewersGroup = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, team.id), eq(groups.name, 'Viewers')))
			.then((rows) => takeFirst(rows, 'nullRole:viewers'));

		const membership = await db
			.select()
			.from(groupMemberships)
			.where(
				and(
					eq(groupMemberships.userId, orphan.id),
					eq(groupMemberships.groupId, viewersGroup.id)
				)
			)
			.then((rows) => rows[0]);

		expect(membership).toBeDefined();

		const updated = takeFirst(
			await db
				.select({ isSystemAdmin: users.isSystemAdmin })
				.from(users)
				.where(eq(users.id, orphan.id)),
			'nullRole:updated'
		);
		expect(updated.isSystemAdmin).toBe(false);
	});

	it('is idempotent — running twice does not duplicate groups or memberships', async () => {
		const db = getDb();
		await bootstrapTeamGroups(db, teamId);

		const groupCount = await db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, teamId), eq(groups.isSystem, true)));

		expect(groupCount.length).toBe(SYSTEM_GROUP_NAMES.length);

		const membershipCount = await db
			.select()
			.from(groupMemberships)
			.where(eq(groupMemberships.userId, userId));

		// Should have exactly one membership in Admins
		expect(membershipCount.length).toBe(1);
	});
});
