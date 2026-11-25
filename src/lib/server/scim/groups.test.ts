import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { users, groups } from '#lib/server/db/schema/index.ts';
import {
	createGroupScim,
	getGroupRow,
	serializeGroup,
	patchGroupScim,
	deleteGroupScim,
	listGroupsScim,
} from './groups';
import { ScimError } from './http';

describe('SCIM groups service (E2.3 stage c)', () => {
	const { getDb } = useTestTransaction();

	async function setup(suffix: string) {
		const db = getDb();
		const { team } = await seedTestTeam('scim-g-' + suffix, db);
		const [u1, u2] = await db
			.insert(users)
			.values([
				{ email: `m1-${suffix}@x.com`, name: 'M1', teamId: team.id },
				{ email: `m2-${suffix}@x.com`, name: 'M2', teamId: team.id },
			])
			.returning({ id: users.id });
		return { db, team, u1: u1!.id, u2: u2!.id };
	}

	it('creates a custom group with members and serializes them', async () => {
		const { db, team, u1 } = await setup('create');
		const { row, created } = await createGroupScim(db, team.id, {
			displayName: 'Engineers',
			externalId: 'g-eng',
			members: [{ value: u1 }],
		});
		expect(created).toBe(true);
		expect(row.isSystem).toBe(false);

		const scim = await serializeGroup(db, row);
		expect(scim.displayName).toBe('Engineers');
		expect((scim.members as unknown[]).length).toBe(1);
		expect((scim.members as Array<{ value: string }>)[0]!.value).toBe(u1);
	});

	it('is idempotent on externalId', async () => {
		const { db, team } = await setup('idem');
		await createGroupScim(db, team.id, { displayName: 'A', externalId: 'g1' });
		const second = await createGroupScim(db, team.id, {
			displayName: 'A renamed',
			externalId: 'g1',
		});
		expect(second.created).toBe(false);
		expect(second.row.displayName).toBe('A renamed');
		const all = await db.select().from(groups).where(eq(groups.externalId, 'g1'));
		expect(all).toHaveLength(1);
	});

	it('add / remove / replace members via PATCH', async () => {
		const { db, team, u1, u2 } = await setup('patch');
		const { row } = await createGroupScim(db, team.id, {
			displayName: 'Team',
			externalId: 'g-t',
		});

		await patchGroupScim(db, team.id, row.id, [
			{ op: 'add', path: 'members', value: [{ value: u1 }] },
		]);
		expect(
			(await serializeGroup(db, (await getGroupRow(db, team.id, row.id))!)).members
		).toHaveLength(1);

		await patchGroupScim(db, team.id, row.id, [
			{ op: 'replace', path: 'members', value: [{ value: u2 }] },
		]);
		const afterReplace = (await serializeGroup(db, (await getGroupRow(db, team.id, row.id))!))
			.members as Array<{ value: string }>;
		expect(afterReplace).toHaveLength(1);
		expect(afterReplace[0]!.value).toBe(u2);

		await patchGroupScim(db, team.id, row.id, [
			{ op: 'remove', path: 'members', value: [{ value: u2 }] },
		]);
		expect(
			(await serializeGroup(db, (await getGroupRow(db, team.id, row.id))!)).members
		).toHaveLength(0);
	});

	it('renames via PATCH displayName', async () => {
		const { db, team } = await setup('rename');
		const { row } = await createGroupScim(db, team.id, {
			displayName: 'Old',
			externalId: 'g-r',
		});
		const updated = await patchGroupScim(db, team.id, row.id, [
			{ op: 'replace', path: 'displayName', value: 'New' },
		]);
		expect(updated.displayName).toBe('New');
	});

	it('refuses to mutate or delete a system group', async () => {
		const { db, team } = await setup('system');
		const [sys] = await db
			.insert(groups)
			.values({ teamId: team.id, name: 'Admins', isSystem: true })
			.returning({ id: groups.id });

		await expect(
			patchGroupScim(db, team.id, sys!.id, [
				{ op: 'replace', path: 'displayName', value: 'X' },
			])
		).rejects.toBeInstanceOf(ScimError);
		await expect(deleteGroupScim(db, team.id, sys!.id)).rejects.toBeInstanceOf(ScimError);
	});

	it('deletes a custom group and supports displayName filter', async () => {
		const { db, team } = await setup('delete');
		const { row } = await createGroupScim(db, team.id, {
			displayName: 'Temp',
			externalId: 'g-d',
		});
		const found = await listGroupsScim(db, team.id, {
			filter: 'displayName eq "Temp"',
			offset: 0,
			limit: 50,
		});
		expect(found.total).toBe(1);

		await deleteGroupScim(db, team.id, row.id);
		expect(await getGroupRow(db, team.id, row.id)).toBeNull();
	});

	it('A3-L-6: a membership PATCH bumps updatedAt so the ETag advances', async () => {
		const { db, team, u1 } = await setup('etag');
		const { row } = await createGroupScim(db, team.id, {
			displayName: 'ETag',
			externalId: 'g-e',
		});

		// Pin updatedAt to a known-old value so a bump is unambiguously detectable.
		const old = new Date('2020-01-01T00:00:00Z');
		await db.update(groups).set({ updatedAt: old }).where(eq(groups.id, row.id));

		await patchGroupScim(db, team.id, row.id, [
			{ op: 'add', path: 'members', value: [{ value: u1 }] },
		]);

		const after = await getGroupRow(db, team.id, row.id);
		expect(after).not.toBeNull();
		// Pre-fix: a member-only change left updatedAt untouched → stale ETag.
		expect(after!.updatedAt.getTime()).toBeGreaterThan(old.getTime());
	});
});
