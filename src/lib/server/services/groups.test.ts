import { describe, it, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import {
	addGroupMember,
	countTeamAdmins,
	createGroup,
	removeGroupMember,
	updateUserSystemGroup,
	groupCarriesPrivilegedCapability,
	LEGACY_ROLE_TO_SYSTEM_GROUP,
} from './groups';
import { setGroupCapabilities } from './capabilities';
import { groups as groupsTable, groupCapabilities, groupMemberships, users } from '../db/schema';

/**
 * Integration tests for {@link removeGroupMember} — last-admin protection
 * (F-02-007). The previous heuristic only checked system groups holding the
 * `settings.team_edit` capability. The new check is identity-agnostic and
 * blocks any removal that would leave the team without a single user holding
 * the admin capability via *any* group.
 *
 * Each test seeds its own team — these scenarios depend on the *absence* of
 * other admin-capable rows in the same team, so a shared team would couple
 * them in subtle ways.
 */
describe('removeGroupMember() — last-admin protection (F-02-007)', () => {
	const { getDb } = useTestTransaction();

	async function freshTeam(label: string) {
		return seedTestTeam(
			`${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			getDb()
		);
	}

	it('blocks removal from a custom admin-capable group when it would leave 0 admins', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('rgm-custom-block');

		const customAdminGroup = await createGroup(db, team.id, user.id, {
			name: 'CustomAdmins',
		});
		await setGroupCapabilities(db, customAdminGroup.id, ['settings.team_edit']);

		const soleAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `sole-admin-${Date.now()}@example.com`,
					name: 'Sole Admin',
					teamId: team.id,
					role: 'member',
				})
				.returning(),
			'groups:soleAdmin'
		);
		await addGroupMember(db, customAdminGroup.id, soleAdmin.id);

		const result = await removeGroupMember(db, customAdminGroup.id, soleAdmin.id, team.id);

		expect(result.success).toBe(false);
		expect(result.reason).toBe('last_admin');
	});

	it('blocks removal from the system Admins group when it would leave 0 admins', async () => {
		const db = getDb();
		const { team } = await freshTeam('rgm-system-block');

		const adminsGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({
					teamId: team.id,
					name: 'Admins',
					isSystem: true,
				})
				.returning(),
			'groups:adminsGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: adminsGroup.id, capability: 'settings.team_edit' });

		const onlyAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `only-admin-${Date.now()}@example.com`,
					name: 'Only Admin',
					teamId: team.id,
					role: 'admin',
				})
				.returning(),
			'groups:onlyAdmin'
		);
		await addGroupMember(db, adminsGroup.id, onlyAdmin.id);

		const result = await removeGroupMember(db, adminsGroup.id, onlyAdmin.id, team.id);

		expect(result.success).toBe(false);
		expect(result.reason).toBe('last_admin');
	});

	it('allows removal from a custom admin-capable group when another admin remains via the system Admins group', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('rgm-multi-admin');

		const systemAdminsGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({
					teamId: team.id,
					name: 'Admins',
					isSystem: true,
				})
				.returning(),
			'groups:systemAdminsGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: systemAdminsGroup.id, capability: 'settings.team_edit' });

		const customAdminGroup = await createGroup(db, team.id, user.id, {
			name: 'CustomAdmins',
		});
		await setGroupCapabilities(db, customAdminGroup.id, ['settings.team_edit']);

		const inserted = await db
			.insert(users)
			.values([
				{
					email: `admin-a-${Date.now()}@example.com`,
					name: 'Admin A',
					teamId: team.id,
					role: 'admin',
				},
				{
					email: `admin-b-${Date.now()}@example.com`,
					name: 'Admin B',
					teamId: team.id,
					role: 'admin',
				},
			])
			.returning();
		const adminA = inserted[0]!;
		const adminB = inserted[1]!;

		await addGroupMember(db, systemAdminsGroup.id, adminA.id);
		await addGroupMember(db, customAdminGroup.id, adminB.id);

		// Remove adminB from the custom group — adminA still holds the cap via the system group.
		const result = await removeGroupMember(db, customAdminGroup.id, adminB.id, team.id);

		expect(result.success).toBe(true);
		expect(result.reason).toBeUndefined();
	});

	it('allows removal from a non-admin group regardless of member count', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('rgm-non-admin');

		const editorsGroup = await createGroup(db, team.id, user.id, {
			name: 'Editors',
		});
		await setGroupCapabilities(db, editorsGroup.id, ['document.create']);

		const soleMember = takeFirst(
			await db
				.insert(users)
				.values({
					email: `editor-${Date.now()}@example.com`,
					name: 'Sole Editor',
					teamId: team.id,
					role: 'member',
				})
				.returning(),
			'groups:soleMember'
		);
		await addGroupMember(db, editorsGroup.id, soleMember.id);

		const result = await removeGroupMember(db, editorsGroup.id, soleMember.id, team.id);

		expect(result.success).toBe(true);
		expect(result.reason).toBeUndefined();
	});

	it('does not count admins from other teams (cross-team isolation)', async () => {
		const db = getDb();
		const { team: ourTeam, user: ourSeed } = await freshTeam('rgm-iso-our');
		const { team: otherTeam, user: otherUser } = await freshTeam('rgm-iso-other');

		// Other team gets its own admin — must NOT count for OUR team.
		const otherAdminsGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({
					teamId: otherTeam.id,
					name: 'Admins',
					isSystem: true,
				})
				.returning(),
			'groups:otherAdminsGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: otherAdminsGroup.id, capability: 'settings.team_edit' });
		await addGroupMember(db, otherAdminsGroup.id, otherUser.id);

		// Our team: a single admin in a custom admin-capable group.
		const ourAdminGroup = await createGroup(db, ourTeam.id, ourSeed.id, {
			name: 'OurAdmins',
		});
		await setGroupCapabilities(db, ourAdminGroup.id, ['settings.team_edit']);

		const ourAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `our-admin-${Date.now()}@example.com`,
					name: 'Our Admin',
					teamId: ourTeam.id,
					role: 'admin',
				})
				.returning(),
			'groups:ourAdmin'
		);
		await addGroupMember(db, ourAdminGroup.id, ourAdmin.id);

		const result = await removeGroupMember(db, ourAdminGroup.id, ourAdmin.id, ourTeam.id);

		expect(result.success).toBe(false);
		expect(result.reason).toBe('last_admin');
	});

	it('returns not_found for groups outside the team', async () => {
		const db = getDb();
		const { team: ourTeam } = await freshTeam('rgm-nf-our');
		const { team: otherTeam, user: otherUser } = await freshTeam('rgm-nf-other');

		const otherGroup = await createGroup(db, otherTeam.id, otherUser.id, {
			name: 'Foreign',
		});

		const result = await removeGroupMember(db, otherGroup.id, otherUser.id, ourTeam.id);
		expect(result.success).toBe(false);
		expect(result.reason).toBe('not_found');
	});
});

/**
 * Standalone tests for {@link countTeamAdmins} — the helper extracted
 * by F-03-019 so both self-lockout guards (`removeGroupMember` +
 * `/api/users.updateRole`) share one query. Tests pin the behavioural
 * contract independently from the call-site tests above, so a future
 * refactor of `removeGroupMember` cannot accidentally regress the
 * helper without these tests catching it.
 */
describe('countTeamAdmins() — F-03-019 shared admin-count source', () => {
	const { getDb } = useTestTransaction();

	async function freshTeam(label: string) {
		return seedTestTeam(
			`${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			getDb()
		);
	}

	it('returns 0 when no group in the team has the admin cap', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('cta-zero');

		// Member group exists but holds no admin cap.
		const memberGroup = await createGroup(db, team.id, user.id, { name: 'Members' });
		await addGroupMember(db, memberGroup.id, user.id);

		expect(await countTeamAdmins(db, team.id)).toBe(0);
	});

	it('counts every distinct user holding settings.team_edit via any group', async () => {
		const db = getDb();
		const { team, user: admin1 } = await freshTeam('cta-many');

		const adminsGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({ teamId: team.id, name: 'Admins', createdById: admin1.id })
				.returning(),
			'cta:adminsGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: adminsGroup.id, capability: 'settings.team_edit' });

		await addGroupMember(db, adminsGroup.id, admin1.id);

		const admin2 = takeFirst(
			await db
				.insert(users)
				.values({
					email: `cta-${Date.now()}@x`,
					name: 'Admin Two',
					teamId: team.id,
					role: 'admin',
				})
				.returning(),
			'cta:admin2'
		);
		await addGroupMember(db, adminsGroup.id, admin2.id);

		expect(await countTeamAdmins(db, team.id)).toBe(2);
	});

	it('does not double-count a user belonging to multiple admin-capable groups', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('cta-distinct');

		for (const name of ['SystemAdmins', 'SuperAdmins']) {
			const g = takeFirst(
				await db
					.insert(groupsTable)
					.values({ teamId: team.id, name, createdById: user.id })
					.returning(),
				`cta:${name}`
			);
			await db
				.insert(groupCapabilities)
				.values({ groupId: g.id, capability: 'settings.team_edit' });
			await addGroupMember(db, g.id, user.id);
		}

		expect(await countTeamAdmins(db, team.id)).toBe(1);
	});

	it('subtracts the excluded (userId, groupId) membership pair', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('cta-exclude');

		const adminGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({ teamId: team.id, name: 'Admins', createdById: user.id })
				.returning(),
			'cta:adminGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: adminGroup.id, capability: 'settings.team_edit' });
		await addGroupMember(db, adminGroup.id, user.id);

		expect(await countTeamAdmins(db, team.id)).toBe(1);
		expect(
			await countTeamAdmins(db, team.id, {
				excludeMembership: { userId: user.id, groupId: adminGroup.id },
			})
		).toBe(0);
	});

	it('cross-team admins are NOT counted (team isolation)', async () => {
		const db = getDb();
		const { team: ourTeam, user: ourUser } = await freshTeam('cta-our');
		const { team: otherTeam, user: otherUser } = await freshTeam('cta-other');

		// Other team has an admin group with the cap.
		const otherAdminGroup = takeFirst(
			await db
				.insert(groupsTable)
				.values({ teamId: otherTeam.id, name: 'OtherAdmins', createdById: otherUser.id })
				.returning(),
			'cta:otherAdminGroup'
		);
		await db
			.insert(groupCapabilities)
			.values({ groupId: otherAdminGroup.id, capability: 'settings.team_edit' });
		await addGroupMember(db, otherAdminGroup.id, otherUser.id);

		// Our team: no admins.
		const ourMemberGroup = await createGroup(db, ourTeam.id, ourUser.id, {
			name: 'OurMembers',
		});
		await addGroupMember(db, ourMemberGroup.id, ourUser.id);

		expect(await countTeamAdmins(db, ourTeam.id)).toBe(0);
		expect(await countTeamAdmins(db, otherTeam.id)).toBe(1);
	});
});

/**
 * Integration tests for {@link updateUserSystemGroup} — the F-03-018
 * replacement for the legacy `updateUserRole` service.
 *
 * Contract pinned here:
 *  - System-group memberships replace transactionally; custom groups
 *    and `users.isSystemAdmin` survive untouched.
 *  - Last-admin guard fires only on outbound-from-Admins moves and
 *    reuses `countTeamAdmins` so custom-admin-groups can rescue.
 *  - Cross-team UUIDs are inert (no leak, no silent write).
 *  - `LEGACY_ROLE_TO_SYSTEM_GROUP` mapping survives wire migrations.
 */
describe('updateUserSystemGroup() — F-03-018', () => {
	const { getDb } = useTestTransaction();

	async function freshTeam(label: string) {
		return seedTestTeam(
			`${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			getDb()
		);
	}

	/**
	 * Provisions the 4 system groups (Admins/Editors/Members/Viewers)
	 * for a team, mirroring the `bootstrapSystemGroups` invariant
	 * without pulling the full bootstrap into every test. Only the
	 * `settings.team_edit` cap matters for these tests; the rest is
	 * irrelevant noise.
	 */
	async function provisionSystemGroups(teamId: string) {
		const db = getDb();
		const rows = await db
			.insert(groupsTable)
			.values([
				{ teamId, name: 'Admins', isSystem: true },
				{ teamId, name: 'Editors', isSystem: true },
				{ teamId, name: 'Members', isSystem: true },
				{ teamId, name: 'Viewers', isSystem: true },
			])
			.returning();
		const byName = Object.fromEntries(rows.map((r) => [r.name, r.id])) as Record<
			'Admins' | 'Editors' | 'Members' | 'Viewers',
			string
		>;
		await db
			.insert(groupCapabilities)
			.values({ groupId: byName.Admins, capability: 'settings.team_edit' });
		return byName;
	}

	it('idempotent: assigning the user to the group they already hold no-ops with success', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-idempotent');
		const sg = await provisionSystemGroups(team.id);

		await addGroupMember(db, sg.Members, user.id);

		const before = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(eq(groupMemberships.userId, user.id));

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Members');

		expect(result.success).toBe(true);

		const after = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(eq(groupMemberships.userId, user.id));

		expect(after.length).toBe(before.length);
	});

	it('moves a user from Members to Admins atomically (single system-group post-state)', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-move');
		const sg = await provisionSystemGroups(team.id);

		await addGroupMember(db, sg.Members, user.id);

		// Need another admin so the last-admin guard does not fire on
		// the future `Members` test that demotes this user.
		const otherAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `other-${Date.now()}@example.com`,
					name: 'Other Admin',
					teamId: team.id,
				})
				.returning(),
			'usg:otherAdmin'
		);
		await addGroupMember(db, sg.Admins, otherAdmin.id);

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Admins');
		expect(result.success).toBe(true);
		expect(result.success && result.user.systemGroup).toBe('Admins');

		const systemMemberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.innerJoin(groupsTable, eq(groupMemberships.groupId, groupsTable.id))
			.where(and(eq(groupMemberships.userId, user.id), eq(groupsTable.isSystem, true)));
		expect(systemMemberships.length).toBe(1);
		expect(systemMemberships[0]?.groupId).toBe(sg.Admins);
	});

	it('preserves custom-group memberships when pivoting system group', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-customs');
		const sg = await provisionSystemGroups(team.id);

		// Custom team-internal group — must survive the system pivot.
		const customGroup = await createGroup(db, team.id, user.id, { name: 'Engineers' });
		await addGroupMember(db, customGroup.id, user.id);
		await addGroupMember(db, sg.Members, user.id);

		const otherAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `oa-${Date.now()}@example.com`,
					name: 'OA',
					teamId: team.id,
				})
				.returning(),
			'usg:oa'
		);
		await addGroupMember(db, sg.Admins, otherAdmin.id);

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Admins');
		expect(result.success).toBe(true);

		const memberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(eq(groupMemberships.userId, user.id));
		const groupIds = memberships.map((m) => m.groupId).sort();
		expect(groupIds).toContain(customGroup.id);
		expect(groupIds).toContain(sg.Admins);
		expect(groupIds).not.toContain(sg.Members);
	});

	it('preserves `users.isSystemAdmin` across the pivot', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-sysadmin');
		const sg = await provisionSystemGroups(team.id);

		await addGroupMember(db, sg.Admins, user.id);

		// Seed user already has `isSystemAdmin: true` from `seedTestTeam`.
		// Add another admin so the demote isn't blocked.
		const otherAdmin = takeFirst(
			await db
				.insert(users)
				.values({
					email: `oa2-${Date.now()}@example.com`,
					name: 'OA2',
					teamId: team.id,
				})
				.returning(),
			'usg:oa2'
		);
		await addGroupMember(db, sg.Admins, otherAdmin.id);

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Viewers');
		expect(result.success).toBe(true);

		const [refreshed] = await db
			.select({ isSystemAdmin: users.isSystemAdmin })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);
		expect(refreshed?.isSystemAdmin).toBe(true);
	});

	it('blocks the move when it would leave the team with zero admins (last_admin)', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-last-admin');
		const sg = await provisionSystemGroups(team.id);

		await addGroupMember(db, sg.Admins, user.id);

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Members');
		expect(result.success).toBe(false);
		expect(!result.success && result.reason).toBe('last_admin');

		const stillAdmin = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(
				and(eq(groupMemberships.userId, user.id), eq(groupMemberships.groupId, sg.Admins))
			);
		expect(stillAdmin.length).toBe(1);
	});

	it('custom Admin-group rescues a demotion from the system Admins group', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-custom-rescue');
		const sg = await provisionSystemGroups(team.id);

		await addGroupMember(db, sg.Admins, user.id);

		// Custom Admin-equivalent group also grants the cap → user keeps
		// admin access through this group after the system demote.
		const customAdmin = await createGroup(db, team.id, user.id, {
			name: 'SuperAdmins',
		});
		await setGroupCapabilities(db, customAdmin.id, ['settings.team_edit']);
		await addGroupMember(db, customAdmin.id, user.id);

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Viewers');
		expect(result.success).toBe(true);

		// `Admins` membership gone; custom Admins membership still there;
		// new `Viewers` membership added.
		const memberships = await db
			.select({ groupId: groupMemberships.groupId })
			.from(groupMemberships)
			.where(eq(groupMemberships.userId, user.id));
		const ids = memberships.map((m) => m.groupId);
		expect(ids).not.toContain(sg.Admins);
		expect(ids).toContain(customAdmin.id);
		expect(ids).toContain(sg.Viewers);
	});

	it('returns user_not_found for cross-team userIds (cross-team isolation)', async () => {
		const db = getDb();
		const { team: ourTeam } = await freshTeam('usg-our');
		const { user: otherUser } = await freshTeam('usg-other');
		await provisionSystemGroups(ourTeam.id);

		const result = await updateUserSystemGroup(db, otherUser.id, ourTeam.id, 'Members');
		expect(result.success).toBe(false);
		expect(!result.success && result.reason).toBe('user_not_found');
	});

	it('returns group_not_found when the team has no system groups provisioned', async () => {
		const db = getDb();
		const { team, user } = await freshTeam('usg-no-sys-groups');

		const result = await updateUserSystemGroup(db, user.id, team.id, 'Admins');
		expect(result.success).toBe(false);
		expect(!result.success && result.reason).toBe('group_not_found');
	});

	it('LEGACY_ROLE_TO_SYSTEM_GROUP maps each legacy enum to its system group counterpart', () => {
		// Drift-guard for the wire-compat mapping used by both the
		// deprecated `/api/users.updateRole` route and the Members
		// page-server action.
		expect(LEGACY_ROLE_TO_SYSTEM_GROUP.admin).toBe('Admins');
		expect(LEGACY_ROLE_TO_SYSTEM_GROUP.member).toBe('Members');
		expect(LEGACY_ROLE_TO_SYSTEM_GROUP.viewer).toBe('Viewers');
	});
});

describe('addGroupMember — F6 cross-tenant guard', () => {
	const { getDb } = useTestTransaction();

	it('drops a user from a different team (no-op); same-team user is added', async () => {
		const db = getDb();
		const a = await seedTestTeam('f6-a', db);
		const b = await seedTestTeam('f6-b', db);
		const group = await createGroup(db, a.team.id, a.user.id, { name: 'Marketing' });

		// Inject team B's user into team A's group → must be a no-op.
		await addGroupMember(db, group.id, b.user.id);
		let members = await db
			.select({ userId: groupMemberships.userId })
			.from(groupMemberships)
			.where(eq(groupMemberships.groupId, group.id));
		expect(members.length).toBe(0);

		// A same-team user IS added.
		await addGroupMember(db, group.id, a.user.id);
		members = await db
			.select({ userId: groupMemberships.userId })
			.from(groupMemberships)
			.where(eq(groupMemberships.groupId, group.id));
		expect(members.map((m) => m.userId)).toEqual([a.user.id]);
	});
});

describe('groupCarriesPrivilegedCapability (A3-H-6)', () => {
	const { getDb } = useTestTransaction();

	async function customGroupWithCap(cap: string) {
		const db = getDb();
		const seed = await seedTestTeam('priv-' + cap + '-' + Date.now(), db);
		const g = takeFirst(
			await db
				.insert(groupsTable)
				.values({ teamId: seed.team.id, name: `Custom ${cap}`, isSystem: false })
				.returning(),
			'priv group'
		);
		await db.insert(groupCapabilities).values({ groupId: g.id, capability: cap });
		return { db, groupId: g.id };
	}

	it('is true for a custom group carrying group.manage', async () => {
		const { db, groupId } = await customGroupWithCap('group.manage');
		expect(await groupCarriesPrivilegedCapability(db, groupId)).toBe(true);
	});

	it('is true for a settings.* / developer.* capability', async () => {
		const a = await customGroupWithCap('settings.team_edit');
		expect(await groupCarriesPrivilegedCapability(a.db, a.groupId)).toBe(true);
		const b = await customGroupWithCap('developer.api_key');
		expect(await groupCarriesPrivilegedCapability(b.db, b.groupId)).toBe(true);
	});

	it('is false for an ordinary capability', async () => {
		const { db, groupId } = await customGroupWithCap('document.create');
		expect(await groupCarriesPrivilegedCapability(db, groupId)).toBe(false);
	});
});
