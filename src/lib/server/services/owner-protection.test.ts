/**
 * Tests for OWN-* team-owner protection.
 *
 * Invariants:
 *   1. The protected owner cannot be suspended or demoted by anyone.
 *   2. A NON-owner admin remains suspendable/demotable (protection is scoped to
 *      the owner only — the signed-off policy).
 *   3. Ownership transfer is owner-only, targets an active admin, and re-points
 *      the protected principal atomically.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { users, teams } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { bootstrapTeamGroups } from '../setup/bootstrapSystemGroups';
import {
	getTeamOwnerId,
	isProtectedOwner,
	assertNotProtectedOwner,
	OwnerProtectedError,
} from './member-protection';
import { suspendUser } from './users';
import { updateUserSystemGroup } from './groups';
import { transferTeamOwnership } from './team-ownership';

describe('owner protection (OWN-*)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;

	beforeEach(async () => {
		const seed = await seedTestTeam('owner-' + Date.now(), getDb());
		teamId = seed.team.id;
	});

	async function makeUser(
		opts: {
			systemAdmin?: boolean;
			suspended?: boolean;
		} = {}
	): Promise<string> {
		const db = getDb();
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: `m-${Math.random().toString(36).slice(2)}@example.com`,
					name: 'Member',
					teamId,
					isSystemAdmin: opts.systemAdmin ?? false,
					suspendedAt: opts.suspended ? new Date() : null,
				})
				.returning(),
			'owner:makeUser'
		);
		return u.id;
	}

	async function setOwner(userId: string): Promise<void> {
		await getDb().update(teams).set({ ownerUserId: userId }).where(eq(teams.id, teamId));
	}

	describe('owner identity helpers', () => {
		it('reads and matches the protected owner', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const other = await makeUser();
			await setOwner(owner);

			expect(await getTeamOwnerId(getDb(), teamId)).toBe(owner);
			expect(await isProtectedOwner(getDb(), teamId, owner)).toBe(true);
			expect(await isProtectedOwner(getDb(), teamId, other)).toBe(false);
		});

		it('assertNotProtectedOwner throws for the owner, resolves otherwise', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const other = await makeUser();
			await setOwner(owner);

			await expect(assertNotProtectedOwner(getDb(), teamId, owner)).rejects.toBeInstanceOf(
				OwnerProtectedError
			);
			await expect(assertNotProtectedOwner(getDb(), teamId, other)).resolves.toBeUndefined();
		});
	});

	describe('suspend', () => {
		it('refuses to suspend the protected owner', async () => {
			const owner = await makeUser({ systemAdmin: true });
			await makeUser({ systemAdmin: true }); // a second admin, so last-admin is not the blocker
			await setOwner(owner);

			await expect(suspendUser(getDb(), owner, teamId, owner)).rejects.toBeInstanceOf(
				OwnerProtectedError
			);

			const row = takeFirst(
				await getDb()
					.select({ suspendedAt: users.suspendedAt })
					.from(users)
					.where(eq(users.id, owner))
					.limit(1),
				'owner:suspendOwner'
			);
			expect(row.suspendedAt).toBeNull();
		});

		it('still suspends a NON-owner admin', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const otherAdmin = await makeUser({ systemAdmin: true });
			await setOwner(owner);

			const result = await suspendUser(getDb(), otherAdmin, teamId, owner);
			expect(result).not.toBeNull();
			expect(result?.id).toBe(otherAdmin);
		});
	});

	describe('demotion via system group', () => {
		it('refuses to demote the protected owner out of Admins', async () => {
			const db = getDb();
			await bootstrapTeamGroups(db, teamId);
			const owner = await makeUser({ systemAdmin: true });
			const otherAdmin = await makeUser({ systemAdmin: true });
			await updateUserSystemGroup(db, owner, teamId, 'Admins');
			await updateUserSystemGroup(db, otherAdmin, teamId, 'Admins');
			await setOwner(owner);

			const result = await updateUserSystemGroup(db, owner, teamId, 'Viewers');
			expect(result).toEqual({ success: false, reason: 'owner_protected' });
		});

		it('still demotes a NON-owner admin (owner remains)', async () => {
			const db = getDb();
			await bootstrapTeamGroups(db, teamId);
			const owner = await makeUser({ systemAdmin: true });
			const otherAdmin = await makeUser({ systemAdmin: true });
			await updateUserSystemGroup(db, owner, teamId, 'Admins');
			await updateUserSystemGroup(db, otherAdmin, teamId, 'Admins');
			await setOwner(owner);

			const result = await updateUserSystemGroup(db, otherAdmin, teamId, 'Viewers');
			expect(result.success).toBe(true);
		});
	});

	describe('transferTeamOwnership', () => {
		it('rejects a non-owner actor', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const otherAdmin = await makeUser({ systemAdmin: true });
			await setOwner(owner);

			const result = await transferTeamOwnership(getDb(), {
				actorId: otherAdmin,
				teamId,
				newOwnerUserId: otherAdmin,
			});
			expect('error' in result).toBe(true);
		});

		it('rejects transfer to a non-admin', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const plainMember = await makeUser();
			await setOwner(owner);

			const result = await transferTeamOwnership(getDb(), {
				actorId: owner,
				teamId,
				newOwnerUserId: plainMember,
			});
			expect('error' in result).toBe(true);
			if ('error' in result) expect(result.error).toMatch(/administrator/i);
		});

		it('rejects transfer to a suspended admin', async () => {
			const owner = await makeUser({ systemAdmin: true });
			const suspendedAdmin = await makeUser({ systemAdmin: true, suspended: true });
			await setOwner(owner);

			const result = await transferTeamOwnership(getDb(), {
				actorId: owner,
				teamId,
				newOwnerUserId: suspendedAdmin,
			});
			expect('error' in result).toBe(true);
			if ('error' in result) expect(result.error).toMatch(/suspended/i);
		});

		it('transfers ownership to another admin and re-points the protected principal', async () => {
			const db = getDb();
			const owner = await makeUser({ systemAdmin: true });
			const otherAdmin = await makeUser({ systemAdmin: true });
			await setOwner(owner);

			const result = await transferTeamOwnership(db, {
				actorId: owner,
				teamId,
				newOwnerUserId: otherAdmin,
			});
			expect('error' in result).toBe(false);

			expect(await getTeamOwnerId(db, teamId)).toBe(otherAdmin);
			expect(await isProtectedOwner(db, teamId, otherAdmin)).toBe(true);
			expect(await isProtectedOwner(db, teamId, owner)).toBe(false);

			// The previous owner is now an ordinary (suspendable) admin.
			const suspended = await suspendUser(db, owner, teamId, otherAdmin);
			expect(suspended?.id).toBe(owner);
		});
	});
});
