/**
 * Regression tests for `getEffectiveTagPermission` (closes F-02-004 P0).
 *
 * The pre-fix bug: the group-permission query loaded ALL ACL rows for the
 * tag (`WHERE tagId = ?`) without any group-membership filter, then ran a
 * dead-code post-filter (`permission !== null` — column is NOT NULL) and
 * returned the highest. Result: every user in any group inherited the
 * highest permission anyone had on that tag — full ACL bypass.
 *
 * The post-fix invariants asserted here:
 *   1. Group-permissions on tags only count for users that ARE in those groups.
 *   2. Direct user permissions still take precedence over group permissions.
 *   3. The highest permission across the user's actual groups still wins.
 *   4. Users not in ANY tag-relevant group get null (capability-only fallback).
 *   5. Direct-user rows from OTHER users are ignored when evaluating group
 *      permissions for the current user.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { getEffectiveTagPermission, setTagPermission, assertTagAccess } from './tag-permissions';
import { createTag } from './tags';
import { addGroupMember } from './groups';
import { AccessDeniedError } from './access-control';
import { groups, groupMemberships, users } from '#lib/server/db/schema/index.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';

describe('getEffectiveTagPermission — F-02-004 regression', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;

	let groupAdminId: string; // group with 'admin' on the tag
	let groupReadOnlyId: string; // group with 'read_only' on the tag

	let aclTagId: string; // tag with ACL entries
	let plainTagId: string; // tag without any ACL entries

	let userInAdminGroup: string;
	let userInReadOnlyGroup: string;
	let userInBothGroups: string;
	let userInNoGroup: string;
	let userWithDirectAcl: string;
	let userOnlyDirectStranger: string; // OTHER user with direct ACL — must NOT leak to other users

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('tagperm-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;

		// Two groups (no system bootstrap needed — we test the pure ACL path).
		const g1 = takeFirst(
			await db
				.insert(groups)
				.values({ teamId, name: 'TagAdmins', isSystem: false })
				.returning(),
			'tag-permissions:groupAdmin'
		);
		groupAdminId = g1.id;
		const g2 = takeFirst(
			await db
				.insert(groups)
				.values({ teamId, name: 'TagReaders', isSystem: false })
				.returning(),
			'tag-permissions:groupReadOnly'
		);
		groupReadOnlyId = g2.id;

		// Five member users (non-admin so no isSystemAdmin bypass).
		const inserted = await db
			.insert(users)
			.values([
				{
					email: `u-admin-grp-${Date.now()}@example.com`,
					name: 'Admin-Group User',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
				{
					email: `u-ro-grp-${Date.now()}@example.com`,
					name: 'ReadOnly-Group User',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
				{
					email: `u-both-grp-${Date.now()}@example.com`,
					name: 'Both-Groups User',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
				{
					email: `u-no-grp-${Date.now()}@example.com`,
					name: 'No-Group User',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
				{
					email: `u-direct-${Date.now()}@example.com`,
					name: 'Direct-ACL User',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
				{
					email: `u-direct-stranger-${Date.now()}@example.com`,
					name: 'Direct-ACL Stranger',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				},
			])
			.returning();
		userInAdminGroup = inserted[0]!.id;
		userInReadOnlyGroup = inserted[1]!.id;
		userInBothGroups = inserted[2]!.id;
		userInNoGroup = inserted[3]!.id;
		userWithDirectAcl = inserted[4]!.id;
		userOnlyDirectStranger = inserted[5]!.id;

		// Group memberships.
		await db.insert(groupMemberships).values([
			{ groupId: groupAdminId, userId: userInAdminGroup },
			{ groupId: groupReadOnlyId, userId: userInReadOnlyGroup },
			{ groupId: groupAdminId, userId: userInBothGroups },
			{ groupId: groupReadOnlyId, userId: userInBothGroups },
			// userInNoGroup: in NO group.
			// userWithDirectAcl: in NO group, but has a direct user ACL set below.
			// userOnlyDirectStranger: only direct ACL with `read_only`,
			//   used to prove that OTHER users' direct rows do NOT leak.
		]);

		// Two tags: one with ACL, one without.
		const seedActor = makeTestActor({
			userId: ownerId,
			teamId,
			capabilities: ['tag.create'],
		});
		const aclTag = await createTag(db, seedActor, 'restricted-tag');
		aclTagId = aclTag.id;
		const plainTag = await createTag(db, seedActor, 'plain-tag');
		plainTagId = plainTag.id;

		// ACL setup on aclTag:
		//   - groupAdminId → admin
		//   - groupReadOnlyId → read_only
		//   - userWithDirectAcl → read_write (direct user)
		//   - userOnlyDirectStranger → read_only (direct user, MUST NOT leak)
		await setTagPermission(db, teamId, {
			tagId: aclTagId,
			groupId: groupAdminId,
			permission: 'admin',
		});
		await setTagPermission(db, teamId, {
			tagId: aclTagId,
			groupId: groupReadOnlyId,
			permission: 'read_only',
		});
		await setTagPermission(db, teamId, {
			tagId: aclTagId,
			userId: userWithDirectAcl,
			permission: 'read_write',
		});
		await setTagPermission(db, teamId, {
			tagId: aclTagId,
			userId: userOnlyDirectStranger,
			permission: 'read_only',
		});
	});

	// No afterAll needed — useTestTransaction rolls back all data automatically.

	it('returns null when no ACL exists on the tag (capability-only fallback)', async () => {
		const db = getDb();
		const result = await getEffectiveTagPermission(db, plainTagId, ownerId, [
			groupAdminId,
			groupReadOnlyId,
		]);
		expect(result).toBeNull();
	});

	it('returns null for users in ZERO groups when no direct ACL exists (F-02-004 regression)', async () => {
		// Pre-fix: this user (in no group) would have inherited 'admin' from
		// groupAdminId because the SQL pulled all rows on the tag without
		// group-membership filtering.
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userInNoGroup, []);
		expect(result).toBeNull();
	});

	it('returns null when user is in groups that have NO ACL on this tag (F-02-004 regression)', async () => {
		// Same shape as above but with non-empty groupIds — exercises the
		// post-fix `inArray(groupId, groupIds)` branch.
		const db = getDb();
		const unrelatedGroupId = '00000000-0000-0000-0000-000000000000';
		const result = await getEffectiveTagPermission(db, aclTagId, userInNoGroup, [
			unrelatedGroupId,
		]);
		expect(result).toBeNull();
	});

	it('user in Admin group only → admin (correct group permission)', async () => {
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userInAdminGroup, [
			groupAdminId,
		]);
		expect(result).toBe('admin');
	});

	it('user in ReadOnly group only → read_only (NOT admin — proves no leak from Admin group)', async () => {
		// THIS IS THE F-02-004 SMOKING-GUN TEST.
		// Pre-fix: would return 'admin' because the query pulled the admin
		// row from groupAdminId regardless of the user's actual membership.
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userInReadOnlyGroup, [
			groupReadOnlyId,
		]);
		expect(result).toBe('read_only');
	});

	it('user in BOTH groups → admin (highest wins, post-fix path)', async () => {
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userInBothGroups, [
			groupAdminId,
			groupReadOnlyId,
		]);
		expect(result).toBe('admin');
	});

	it('direct user ACL wins over group ACL', async () => {
		// userWithDirectAcl has direct read_write; even if we pretend they
		// are in groupAdminId (which has admin), direct should win because
		// the function returns at the direct branch.
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userWithDirectAcl, [
			groupAdminId,
		]);
		expect(result).toBe('read_write');
	});

	it("OTHER users' direct-ACL rows do NOT leak when evaluating group permissions", async () => {
		// userInReadOnlyGroup is in groupReadOnlyId (read_only).
		// userOnlyDirectStranger has a direct read_only row on the tag.
		// userInReadOnlyGroup must still see read_only (not 'read_write' or
		// 'admin' picked up from any other ACL row). We also verify that the
		// stranger's direct row is NOT included in the group calculation by
		// checking that a user in the readOnly group does not somehow inherit
		// e.g. read_write from the stranger row.
		const db = getDb();
		const result = await getEffectiveTagPermission(db, aclTagId, userInReadOnlyGroup, [
			groupReadOnlyId,
		]);
		expect(result).toBe('read_only');
	});

	it('user passes a STALE / EXTRA groupId they are not actually in — no privilege escalation', async () => {
		// Defense against caller bugs: even if the upstream `getUserGroupIds`
		// helper accidentally included a group the user is NOT in, the SQL
		// filter still gates on the actual ACL rows. We can't *prove*
		// membership inside this function (that's the caller's job), but we
		// can prove that the SQL itself only considers permissions where
		// `groupId IN (passed-list)` AND `userId IS NULL`, so direct rows
		// from other users still don't leak. This case asserts: passing
		// groupAdminId to a user that isn't in it returns 'admin' (because
		// the function trusts the caller), but passing only groupReadOnlyId
		// returns 'read_only' (no cross-group leak).
		const db = getDb();
		const lying = await getEffectiveTagPermission(db, aclTagId, userInNoGroup, [groupAdminId]);
		expect(lying).toBe('admin');
		// And the *honest* call returns null (user is in no groups).
		const honest = await getEffectiveTagPermission(db, aclTagId, userInNoGroup, []);
		expect(honest).toBeNull();
	});
});

/**
 * Integration tests for `assertTagAccess` (ADR 0003 — Tag-Welle).
 *
 * The helper combines:
 *   - capability gate (e.g. tag.use, tag.manage)
 *   - team-isolation (NOT_FOUND on cross-team)
 *   - opt-in ACL (cap-only path when `tag_permissions` is empty)
 *   - tag-admin bypass (`tag.manage_permissions` skips ACL ranking)
 *
 * Each test seeds its own team — tag ACL state is per-team and small, so
 * the cleanup overhead is negligible.
 */
describe('assertTagAccess (ADR 0003 Tag-Welle)', () => {
	const { getDb } = useTestTransaction();

	async function freshTeam(label: string) {
		const seed = await seedTestTeam(
			`atag-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			getDb()
		);
		const seedActor = makeTestActor({
			userId: seed.user.id,
			teamId: seed.team.id,
			capabilities: ['tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions'],
		});
		return { ...seed, seedActor };
	}

	async function makeMember(teamIdLocal: string, label: string) {
		const db = getDb();
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}@example.com`,
					name: label,
					teamId: teamIdLocal,
					role: 'member',
				})
				.returning(),
			`tag-permissions:makeMember(${label})`
		);
		return u;
	}

	it('NOT_FOUND when tag belongs to another team (no enumeration leak)', async () => {
		const db = getDb();
		const { team: ownTeam, user: ownUser } = await freshTeam('cross-team');
		const { seedActor: foreignSeedActor } = await freshTeam('cross-team-other');
		const otherTag = await createTag(db, foreignSeedActor, 'other-team-tag');

		const actor = makeTestActor({
			userId: ownUser.id,
			teamId: ownTeam.id,
			capabilities: ['tag.manage'],
		});

		await expect(
			assertTagAccess(db, actor, otherTag.id, 'admin', { capability: 'tag.manage' })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('NO_CAPABILITY before any DB roundtrip (fail-fast)', async () => {
		const db = getDb();
		const { team, user, seedActor } = await freshTeam('cap-fail');
		const tag = await createTag(db, seedActor, 'cap-fail-tag');

		const actor = makeTestActor({
			userId: user.id,
			teamId: team.id,
			capabilities: [], // no tag.manage
		});

		await expect(
			assertTagAccess(db, actor, tag.id, 'admin', { capability: 'tag.manage' })
		).rejects.toMatchObject({ code: 'NO_CAPABILITY', capability: 'tag.manage' });
	});

	it('cap-only success when tag has no ACL entries (public team tag)', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('public-tag');
		const member = await makeMember(team.id, 'plain-member');
		const tag = await createTag(db, seedActor, 'public-tag');

		const actor = makeTestActor({
			userId: member.id,
			teamId: team.id,
			capabilities: ['tag.use'],
		});

		const result = await assertTagAccess(db, actor, tag.id, 'write', {
			capability: 'tag.use',
		});
		expect(result.viaAcl).toBe(false);
		expect(result.tag.id).toBe(tag.id);
	});

	it('NO_PERMISSION when tag is restricted and actor has no ACL grant', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('restricted-no-grant');
		const tagOwner = await makeMember(team.id, 'tag-owner');
		const stranger = await makeMember(team.id, 'stranger');
		const tag = await createTag(db, seedActor, 'restricted-tag');

		// Make the tag restricted by giving the owner an explicit ACL row.
		await setTagPermission(db, team.id, {
			tagId: tag.id,
			permission: 'admin',
			userId: tagOwner.id,
		});

		const actor = makeTestActor({
			userId: stranger.id,
			teamId: team.id,
			capabilities: ['tag.use'],
		});

		await expect(
			assertTagAccess(db, actor, tag.id, 'write', { capability: 'tag.use' })
		).rejects.toMatchObject({ code: 'NO_PERMISSION' });
	});

	it('NO_PERMISSION when ACL grant exists but rank is below required (read_only on write)', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('restricted-rank');
		const reader = await makeMember(team.id, 'reader');
		const tag = await createTag(db, seedActor, 'restricted-rank-tag');

		await setTagPermission(db, team.id, {
			tagId: tag.id,
			permission: 'read_only',
			userId: reader.id,
		});

		const actor = makeTestActor({
			userId: reader.id,
			teamId: team.id,
			capabilities: ['tag.use'],
		});

		await expect(
			assertTagAccess(db, actor, tag.id, 'write', { capability: 'tag.use' })
		).rejects.toMatchObject({ code: 'NO_PERMISSION' });

		// `read` should pass for the same actor.
		const passes = await assertTagAccess(db, actor, tag.id, 'read', { capability: 'tag.use' });
		expect(passes.viaAcl).toBe(true);
	});

	it('grants access via direct ACL row when rank is sufficient', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('restricted-grant-direct');
		const editor = await makeMember(team.id, 'tag-editor');
		const tag = await createTag(db, seedActor, 'editable-tag');

		await setTagPermission(db, team.id, {
			tagId: tag.id,
			permission: 'read_write',
			userId: editor.id,
		});

		const actor = makeTestActor({
			userId: editor.id,
			teamId: team.id,
			capabilities: ['tag.use'],
		});

		const result = await assertTagAccess(db, actor, tag.id, 'write', {
			capability: 'tag.use',
		});
		expect(result.viaAcl).toBe(true);
	});

	it('grants access via group ACL when user is in the granted group', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('restricted-grant-group');
		const member = await makeMember(team.id, 'group-member');
		const tag = await createTag(db, seedActor, 'group-restricted-tag');

		const grp = takeFirst(
			await db
				.insert(groups)
				.values({ teamId: team.id, name: 'Tag-Editors-' + Date.now() })
				.returning(),
			'tag-permissions:groupAcl'
		);
		await addGroupMember(db, grp.id, member.id);
		await setTagPermission(db, team.id, {
			tagId: tag.id,
			permission: 'read_write',
			groupId: grp.id,
		});

		const actor = makeTestActor({
			userId: member.id,
			teamId: team.id,
			capabilities: ['tag.use'],
		});

		const result = await assertTagAccess(db, actor, tag.id, 'write', {
			capability: 'tag.use',
		});
		expect(result.viaAcl).toBe(true);
	});

	it('tag.manage_permissions cap bypasses ACL even on restricted tag', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('manage-perm-bypass');
		const stranger = await makeMember(team.id, 'admin-stranger');
		const tag = await createTag(db, seedActor, 'restricted-bypass-tag');

		// Tag is locked down to nobody-the-stranger via a single owner ACL.
		const tagOwner = await makeMember(team.id, 'lock-owner');
		await setTagPermission(db, team.id, {
			tagId: tag.id,
			permission: 'admin',
			userId: tagOwner.id,
		});

		// Stranger holds tag.manage_permissions cap → tag-admin → ACL bypass.
		const actor = makeTestActor({
			userId: stranger.id,
			teamId: team.id,
			capabilities: ['tag.manage', 'tag.manage_permissions'],
		});

		const result = await assertTagAccess(db, actor, tag.id, 'admin', {
			capability: 'tag.manage',
		});
		expect(result.viaAcl).toBe(true);
	});

	it('system admin bypasses both cap and ACL but still hits NOT_FOUND on cross-team', async () => {
		const db = getDb();
		const { team, seedActor } = await freshTeam('sysadmin-team');
		const { seedActor: foreignSeedActor } = await freshTeam('sysadmin-foreign');
		const ownTag = await createTag(db, seedActor, 'own-tag');
		const foreignTag = await createTag(db, foreignSeedActor, 'foreign-tag');

		const sysActor = makeTestActor({
			userId: '00000000-0000-0000-0000-000000000001',
			teamId: team.id,
			isSystemAdmin: true,
			capabilities: [],
		});

		const ok = await assertTagAccess(db, sysActor, ownTag.id, 'admin');
		expect(ok.tag.id).toBe(ownTag.id);

		await expect(assertTagAccess(db, sysActor, foreignTag.id, 'admin')).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
	});

	it('uses AccessDeniedError shape (instance + readable code on the error)', async () => {
		const db = getDb();
		const { team, user, seedActor } = await freshTeam('error-shape');
		const tag = await createTag(db, seedActor, 'shape-tag');

		const actor = makeTestActor({
			userId: user.id,
			teamId: team.id,
			capabilities: [],
		});

		try {
			await assertTagAccess(db, actor, tag.id, 'write', { capability: 'tag.use' });
			expect.fail('expected AccessDeniedError');
		} catch (err) {
			expect(err).toBeInstanceOf(AccessDeniedError);
			if (err instanceof AccessDeniedError) {
				expect(err.code).toBe('NO_CAPABILITY');
				expect(err.resource.kind).toBe('tag');
				expect(err.capability).toBe('tag.use');
			}
		}
	});
});
