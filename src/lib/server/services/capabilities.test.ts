import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import {
	loadUserCapabilities,
	setGroupCapabilities,
	getGroupCapabilities,
	AdminsGroupProtected,
	UnknownCapability,
} from './capabilities';
import { addGroupMember, createGroup } from './groups';
import type { Capability } from '../policies/capabilities';
import { groups as groupsTable, groupCapabilities } from '../db/schema';

describe('Capabilities Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('caps-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	describe('loadUserCapabilities()', () => {
		it('returns empty set for user with no group memberships', async () => {
			const db = getDb();
			// Create a fresh user with no group memberships
			const { users } = await import('../db/schema');
			const loneUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `lone-${Date.now()}@example.com`,
						name: 'Lone User',
						teamId,
						role: 'member',
					})
					.returning(),
				'capabilities:loneUser'
			);

			const caps = await loadUserCapabilities(db, loneUser.id, teamId);
			expect(caps.size).toBe(0);
		});

		it('returns union of capabilities from all group memberships', async () => {
			const db = getDb();

			const groupA = await createGroup(db, teamId, userId, { name: 'GroupA-' + Date.now() });
			const groupB = await createGroup(db, teamId, userId, { name: 'GroupB-' + Date.now() });

			const capsA: Capability[] = ['document.create', 'tag.create'];
			const capsB: Capability[] = ['member.invite', 'collection.create'];

			await setGroupCapabilities(db, groupA.id, capsA);
			await setGroupCapabilities(db, groupB.id, capsB);

			// Create a test user and add to both groups
			const { users } = await import('../db/schema');
			const testUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `multi-${Date.now()}@example.com`,
						name: 'Multi User',
						teamId,
						role: 'member',
					})
					.returning(),
				'capabilities:multiUser'
			);

			await addGroupMember(db, groupA.id, testUser.id);
			await addGroupMember(db, groupB.id, testUser.id);

			const caps = await loadUserCapabilities(db, testUser.id, teamId);

			expect(caps.has('document.create')).toBe(true);
			expect(caps.has('tag.create')).toBe(true);
			expect(caps.has('member.invite')).toBe(true);
			expect(caps.has('collection.create')).toBe(true);
			expect(caps.has('settings.team_edit')).toBe(false);
		});

		it('deduplicates capabilities appearing in multiple groups', async () => {
			const db = getDb();

			const g1 = await createGroup(db, teamId, userId, { name: 'Dup1-' + Date.now() });
			const g2 = await createGroup(db, teamId, userId, { name: 'Dup2-' + Date.now() });

			await setGroupCapabilities(db, g1.id, ['document.create', 'tag.use']);
			await setGroupCapabilities(db, g2.id, ['document.create', 'collection.create']);

			const { users } = await import('../db/schema');
			const testUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `dup-${Date.now()}@example.com`,
						name: 'Dup User',
						teamId,
						role: 'member',
					})
					.returning(),
				'capabilities:dupUser'
			);

			await addGroupMember(db, g1.id, testUser.id);
			await addGroupMember(db, g2.id, testUser.id);

			const caps = await loadUserCapabilities(db, testUser.id, teamId);
			// Set deduplicates automatically
			expect(caps.has('document.create')).toBe(true);
			expect([...caps].filter((c) => c === 'document.create').length).toBe(1);
		});
	});

	describe('setGroupCapabilities() / getGroupCapabilities()', () => {
		it('sets and reads back capabilities', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, { name: 'CapTest-' + Date.now() });
			const toSet: Capability[] = ['document.create', 'tag.create', 'member.invite'];

			await setGroupCapabilities(db, group.id, toSet);
			const result = await getGroupCapabilities(db, group.id);

			expect(result.sort()).toEqual(toSet.sort());
		});

		it('replaces existing capabilities on re-set', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, {
				name: 'CapReplace-' + Date.now(),
			});

			await setGroupCapabilities(db, group.id, ['document.create', 'tag.create']);
			await setGroupCapabilities(db, group.id, ['member.invite']);

			const result = await getGroupCapabilities(db, group.id);
			expect(result).toEqual(['member.invite']);
		});

		it('handles empty capability list', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, { name: 'CapEmpty-' + Date.now() });

			await setGroupCapabilities(db, group.id, ['document.create']);
			await setGroupCapabilities(db, group.id, []);

			const result = await getGroupCapabilities(db, group.id);
			expect(result).toEqual([]);
		});
	});

	describe('setGroupCapabilities() — Admins-Group protection (F-02-006)', () => {
		it('throws AdminsGroupProtected when called on the system Admins group', async () => {
			const db = getDb();
			const adminsGroup = takeFirst(
				await db
					.insert(groupsTable)
					.values({
						teamId,
						name: 'Admins',
						isSystem: true,
						description: 'System admins group (test)',
					})
					.returning(),
				'capabilities:adminsGroup'
			);

			await expect(
				setGroupCapabilities(db, adminsGroup.id, ['document.create'])
			).rejects.toBeInstanceOf(AdminsGroupProtected);

			// Capabilities must remain empty — the protected throw must abort
			// the DELETE/INSERT before either statement runs.
			const caps = await getGroupCapabilities(db, adminsGroup.id);
			expect(caps).toEqual([]);
		});

		it('matches the Admins name case-insensitively', async () => {
			const db = getDb();
			const adminsGroup = takeFirst(
				await db
					.insert(groupsTable)
					.values({
						teamId,
						name: 'ADMINS',
						isSystem: true,
					})
					.returning(),
				'capabilities:adminsGroupCI'
			);

			await expect(setGroupCapabilities(db, adminsGroup.id, [])).rejects.toBeInstanceOf(
				AdminsGroupProtected
			);
		});

		it('allows mutation on other system groups (e.g. Editors)', async () => {
			const db = getDb();
			const editorsGroup = takeFirst(
				await db
					.insert(groupsTable)
					.values({
						teamId,
						name: 'Editors',
						isSystem: true,
					})
					.returning(),
				'capabilities:editorsGroup'
			);

			await expect(
				setGroupCapabilities(db, editorsGroup.id, ['document.create'])
			).resolves.toBeUndefined();

			const caps = await getGroupCapabilities(db, editorsGroup.id);
			expect(caps).toEqual(['document.create']);
		});

		it('allows mutation on a custom (non-system) group named "Admins"', async () => {
			const db = getDb();
			const customGroup = await createGroup(db, teamId, userId, {
				name: 'Admins', // user-created, isSystem defaults to false
			});

			await expect(
				setGroupCapabilities(db, customGroup.id, ['document.create'])
			).resolves.toBeUndefined();

			const caps = await getGroupCapabilities(db, customGroup.id);
			expect(caps).toEqual(['document.create']);
		});
	});

	describe('capability validation (F-05-014)', () => {
		it('setGroupCapabilities rejects an unknown capability', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, { name: 'Bad-' + Date.now() });
			await expect(
				setGroupCapabilities(db, group.id, [
					'document.create',
					'totally.made.up' as Capability,
				])
			).rejects.toBeInstanceOf(UnknownCapability);

			// Nothing was written (the guard runs before any DB work).
			expect(await getGroupCapabilities(db, group.id)).toEqual([]);
		});

		it('the DB CHECK constraint rejects a direct insert of an invalid capability', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, { name: 'Direct-' + Date.now() });
			await expect(
				db
					.insert(groupCapabilities)
					.values({ groupId: group.id, capability: 'not.a.capability' })
			).rejects.toBeDefined();
		});
	});
});
