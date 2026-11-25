import { describe, it, expect } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { users, groups, groupMemberships, apiKeys } from '#lib/server/db/schema/index.ts';
import {
	provisionUser,
	listUsers,
	getUser,
	deactivateUser,
	reactivateUser,
	updateUserAttributes,
	serializeUser,
	parseUserFilter,
	mapPatchToChanges,
	mapEmail,
	ScimFilterError,
} from './users';
import { ScimError } from './http';

describe('SCIM users service (E2.3 stage b)', () => {
	const { getDb } = useTestTransaction();

	async function setup(suffix: string) {
		const db = getDb();
		const { team } = await seedTestTeam('scim-u-' + suffix, db);
		// SCIM new users land in the Viewers system group.
		const [viewers] = await db
			.insert(groups)
			.values({ teamId: team.id, name: 'Viewers', isSystem: true })
			.returning({ id: groups.id });
		return { db, team, viewersId: viewers!.id };
	}

	it('creates a user, adds them to Viewers, and serializes active', async () => {
		const { db, team, viewersId } = await setup('create');
		const { row, created } = await provisionUser(db, team.id, {
			userName: 'Jane@Acme.com',
			displayName: 'Jane Doe',
			externalId: 'ext-1',
		});
		expect(created).toBe(true);
		expect(row.email).toBe('jane@acme.com');

		const members = await db
			.select()
			.from(groupMemberships)
			.where(
				and(eq(groupMemberships.groupId, viewersId), eq(groupMemberships.userId, row.id))
			);
		expect(members).toHaveLength(1);

		const scim = serializeUser(row);
		expect(scim.userName).toBe('jane@acme.com');
		expect(scim.active).toBe(true);
		expect(scim.externalId).toBe('ext-1');
	});

	it('is idempotent on externalId (update, not duplicate)', async () => {
		const { db, team } = await setup('idem-ext');
		await provisionUser(db, team.id, { userName: 'a@x.com', externalId: 'ext-9' });
		const second = await provisionUser(db, team.id, {
			userName: 'a@x.com',
			displayName: 'Renamed',
			externalId: 'ext-9',
		});
		expect(second.created).toBe(false);
		expect(second.row.name).toBe('Renamed');
		const sameExt = await db
			.select()
			.from(users)
			.where(and(eq(users.teamId, team.id), eq(users.externalId, 'ext-9')));
		expect(sameExt).toHaveLength(1);
	});

	it('matches an existing user by email when no externalId is given', async () => {
		const { db, team } = await setup('idem-email');
		const first = await provisionUser(db, team.id, { userName: 'b@x.com' });
		const second = await provisionUser(db, team.id, { userName: 'B@x.com' });
		expect(second.created).toBe(false);
		expect(second.row.id).toBe(first.row.id);
	});

	it('deactivates (suspend) and reactivates without deleting', async () => {
		const { db, team } = await setup('deact');
		const { row } = await provisionUser(db, team.id, { userName: 'c@x.com' });
		const off = await deactivateUser(db, team.id, row.id);
		expect(off!.suspendedAt).not.toBeNull();
		expect(serializeUser(off!).active).toBe(false);
		// Still present (not hard-deleted).
		expect(await getUser(db, team.id, row.id)).not.toBeNull();

		const on = await reactivateUser(db, team.id, row.id);
		expect(serializeUser(on!).active).toBe(true);
	});

	it('lists with eq / co / sw filters', async () => {
		const { db, team } = await setup('filter');
		await provisionUser(db, team.id, { userName: 'alice@corp.com' });
		await provisionUser(db, team.id, { userName: 'bob@other.com' });

		const eqRes = await listUsers(db, team.id, {
			filter: 'userName eq "alice@corp.com"',
			offset: 0,
			limit: 50,
		});
		expect(eqRes.total).toBe(1);
		expect(eqRes.rows[0]!.email).toBe('alice@corp.com');

		const coRes = await listUsers(db, team.id, {
			filter: 'email co "corp"',
			offset: 0,
			limit: 50,
		});
		expect(coRes.total).toBe(1);

		const swRes = await listUsers(db, team.id, {
			filter: 'userName sw "bob"',
			offset: 0,
			limit: 50,
		});
		expect(swRes.total).toBe(1);
	});

	it('rejects an unsupported filter', () => {
		expect(() => parseUserFilter('displayName pr')).toThrow(ScimFilterError);
		expect(() => parseUserFilter('userName eq')).toThrow(ScimFilterError);
	});

	it('maps PATCH operations onto the whitelisted change set', () => {
		expect(mapPatchToChanges([{ op: 'replace', path: 'active', value: false }])).toEqual({
			active: false,
		});
		expect(
			mapPatchToChanges([{ op: 'replace', path: 'displayName', value: 'New Name' }])
		).toEqual({ name: 'New Name' });
		// Pathless replace with a partial object.
		expect(
			mapPatchToChanges([{ op: 'replace', value: { active: true, externalId: 'e2' } }])
		).toEqual({ active: true, externalId: 'e2' });
		// Unknown path ignored.
		expect(mapPatchToChanges([{ op: 'replace', path: 'roles', value: 'x' }])).toEqual({});
	});
});

describe('mapEmail (C1 identity normalization)', () => {
	it('normalizes an email userName (trim + lowercase)', () => {
		expect(mapEmail({ userName: '  Alice@Example.COM ' })).toBe('alice@example.com');
	});

	it('normalizes the primary emails[] value incl. trimming whitespace (C1 drift fix)', () => {
		expect(
			mapEmail({
				userName: 'svc-account',
				emails: [{ value: '  Bob@Example.COM ', primary: true }],
			})
		).toBe('bob@example.com');
	});

	it('returns null when no email is derivable', () => {
		expect(mapEmail({ userName: 'svc-account' })).toBeNull();
	});
});

/**
 * TA-01: the last-admin lockout guard (A3-M-10), credential revocation (A3-M-13)
 * and collab termination (A3-M-12) must hold on EVERY verb that can flip `active`,
 * not just DELETE. PUT/PATCH `active:false` (the canonical Okta/Entra
 * deprovisioning op) and the provision upsert previously bypassed all three.
 */
describe('SCIM deactivation guards apply on every verb (TA-01)', () => {
	const { getDb } = useTestTransaction();

	/** Seeds a team whose only admin is the seeded `isSystemAdmin` user. */
	async function setupTeam(suffix: string) {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('scim-lock-' + suffix, db);
		return { db, team, admin };
	}

	async function addRegularUser(db: ReturnType<typeof getDb>, teamId: string, email: string) {
		const { row } = await provisionUser(db, teamId, { userName: email });
		return row;
	}

	it('updateUserAttributes (PUT/PATCH path) refuses to deactivate the last admin', async () => {
		const { db, team, admin } = await setupTeam('upd-admin');
		await expect(
			updateUserAttributes(db, team.id, admin.id, { active: false })
		).rejects.toMatchObject({ status: 409 });
		// Guard fired before any write — the admin stays active.
		const after = await getUser(db, team.id, admin.id);
		expect(after!.suspendedAt).toBeNull();
	});

	it('provisionUser (upsert path) refuses to deactivate the last admin', async () => {
		const { db, team, admin } = await setupTeam('prov-admin');
		await expect(
			provisionUser(db, team.id, { userName: admin.email, active: false })
		).rejects.toBeInstanceOf(ScimError);
		const after = await getUser(db, team.id, admin.id);
		expect(after!.suspendedAt).toBeNull();
	});

	it('deactivateUser (DELETE path) still refuses to deactivate the last admin', async () => {
		const { db, team, admin } = await setupTeam('del-admin');
		await expect(deactivateUser(db, team.id, admin.id)).rejects.toMatchObject({
			status: 409,
		});
	});

	it('deactivating a non-admin via updateUserAttributes suspends AND revokes credentials', async () => {
		const { db, team } = await setupTeam('offboard');
		const target = await addRegularUser(db, team.id, 'leaver@acme.com');
		// A live API key that off-boarding must revoke.
		await db.insert(apiKeys).values({
			teamId: team.id,
			userId: target.id,
			name: 'test key',
			keyHash: 'hash-' + target.id,
			keyPrefix: 'kb_test1',
		});

		const off = await updateUserAttributes(db, team.id, target.id, { active: false });
		expect(off!.suspendedAt).not.toBeNull();

		const [key] = await db.select().from(apiKeys).where(eq(apiKeys.userId, target.id));
		expect(key!.revokedAt).not.toBeNull(); // A3-M-13: credentials revoked, not just flagged.
	});

	it('reactivating a suspended non-admin via updateUserAttributes clears the suspension', async () => {
		const { db, team } = await setupTeam('reactivate');
		const target = await addRegularUser(db, team.id, 'returner@acme.com');
		await updateUserAttributes(db, team.id, target.id, { active: false });

		const on = await updateUserAttributes(db, team.id, target.id, { active: true });
		expect(on!.suspendedAt).toBeNull();
		expect(serializeUser(on!).active).toBe(true);
	});
});
