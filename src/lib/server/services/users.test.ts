import { beforeEach, describe, it, expect, vi } from 'vitest';
import { listTeamUsers, suspendUser, LastAdminError, preferencesPatchSchema } from './users';
import { PALETTES } from '#lib/types/theme-palette.ts';
import { createApiKey, validateApiKey } from './api-keys';
import {
	registerCollabConnection,
	countCollabConnections,
} from '#lib/server/collaboration/connection-registry.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { users, apiKeys } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

describe('listTeamUsers — F-03-034 PII / DSGVO field-level redaction', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;

	beforeEach(async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`listusers-${Date.now()}`, db);
		teamId = seeded.team.id;

		// Add a second member so the list returns >1 row and
		// any per-row redaction logic is exercised more than once.
		takeFirst(
			await db
				.insert(users)
				.values({
					email: `second-${Date.now()}@example.com`,
					name: 'Second Member',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				})
				.returning()
		);
	});

	it('strips `email` by default (no admin/member-mgmt capability)', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`default-${Date.now()}`, db);
		const list = await listTeamUsers(db, seeded.team.id);
		expect(list.length).toBeGreaterThan(0);
		for (const row of list) {
			// `email` is a hot key on the canonical safeFields shape;
			// the public shape MUST NOT contain it. Using `in` so an
			// accidental `email: undefined` would also fail.
			expect('email' in row).toBe(false);
		}
	});

	it('also strips `lastActiveAt` by default (presence-signal leak)', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`presence-${Date.now()}`, db);
		const list = await listTeamUsers(db, seeded.team.id);
		expect(list[0]).toBeDefined();
		expect('lastActiveAt' in list[0]!).toBe(false);
	});

	it('returns `email` when `includeEmail: true` is passed explicitly', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`include-${Date.now()}`, db);
		const list = await listTeamUsers(db, seeded.team.id, { includeEmail: true });
		expect(list.length).toBeGreaterThan(0);
		for (const row of list) {
			expect('email' in row).toBe(true);
			const email = (row as unknown as { email: string }).email;
			expect(email).toMatch(/@example\.com$/);
		}
	});

	it('keeps `name` and structural fields in BOTH shapes (UI must keep working)', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`structural-${Date.now()}`, db);
		const redacted = await listTeamUsers(db, seeded.team.id);
		const full = await listTeamUsers(db, seeded.team.id, { includeEmail: true });

		// At-mention UI needs id + name + role/isSystemAdmin in both.
		for (const row of [...redacted, ...full]) {
			expect(typeof row.id).toBe('string');
			expect(typeof row.name === 'string' || row.name === null).toBe(true);
			expect(typeof row.isSystemAdmin).toBe('boolean');
		}
	});

	it('preserves stable `asc(name)` ordering in both shapes', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`order-${Date.now()}`, db);

		// Insert two more members with deterministic name order.
		takeFirst(
			await db
				.insert(users)
				.values({
					email: `a-${Date.now()}@x`,
					name: 'Aardvark',
					teamId: seeded.team.id,
					role: 'member',
				})
				.returning()
		);
		takeFirst(
			await db
				.insert(users)
				.values({
					email: `z-${Date.now()}@x`,
					name: 'Zebra',
					teamId: seeded.team.id,
					role: 'member',
				})
				.returning()
		);

		const redacted = await listTeamUsers(db, seeded.team.id);
		const full = await listTeamUsers(db, seeded.team.id, { includeEmail: true });

		expect(redacted.map((r) => r.name)).toEqual(full.map((r) => r.name));
	});
});

describe('suspendUser — proactive credential kill-switch (A3-M-13)', () => {
	const { getDb } = useTestTransaction();

	it("proactively revokes the suspended user's API keys", async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`suspend-${Date.now()}`, db);
		const teamId = seeded.team.id;
		const target = takeFirst(
			await db
				.insert(users)
				.values({
					email: `kill-${Date.now()}@example.com`,
					name: 'Target',
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'suspend target'
		);
		const key = await createApiKey(db, target.id, teamId, 'Kill Me');
		expect(await validateApiKey(db, key.token)).not.toBeNull();

		await suspendUser(db, target.id, teamId, seeded.user.id);

		// Key is proactively revoked (revokedAt set), not just lazily rejected.
		const [row] = await db
			.select({ revokedAt: apiKeys.revokedAt })
			.from(apiKeys)
			.where(eq(apiKeys.userId, target.id));
		expect(row?.revokedAt).not.toBeNull();
		expect(await validateApiKey(db, key.token)).toBeNull();
	});

	it('A3-M-12: force-closes the suspended user’s live collab sockets', async () => {
		const db = getDb();
		const seeded = await seedTestTeam(`suspend-collab-${Date.now()}`, db);
		const teamId = seeded.team.id;
		const target = takeFirst(
			await db
				.insert(users)
				.values({
					email: `collab-kill-${Date.now()}@example.com`,
					name: 'Editor',
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'suspend collab target'
		);

		// Simulate two live editing sockets for the target user.
		const sock1 = { close: vi.fn() };
		const sock2 = { close: vi.fn() };
		registerCollabConnection(target.id, 's1', sock1);
		registerCollabConnection(target.id, 's2', sock2);
		expect(countCollabConnections(target.id)).toBe(2);

		await suspendUser(db, target.id, teamId, seeded.user.id);

		// Both sockets are force-closed and the registry entry is cleared.
		expect(sock1.close).toHaveBeenCalledTimes(1);
		expect(sock2.close).toHaveBeenCalledTimes(1);
		expect(countCollabConnections(target.id)).toBe(0);
	});

	it('refuses to suspend the last admin (A3-M-10)', async () => {
		const db = getDb();
		const seed = await seedTestTeam('lastadmin-' + Date.now(), db);
		// seed.user is the team's only admin (isSystemAdmin).
		await expect(suspendUser(db, seed.user.id, seed.team.id, seed.user.id)).rejects.toThrow(
			LastAdminError
		);
	});

	it('allows suspending an admin when another admin remains', async () => {
		const db = getDb();
		const seed = await seedTestTeam('twoadmins-' + Date.now(), db);
		const second = takeFirst(
			await db
				.insert(users)
				.values({
					email: `a2-${Date.now()}@example.com`,
					name: 'Second Admin',
					teamId: seed.team.id,
					isSystemAdmin: true,
				})
				.returning(),
			'second admin'
		);
		const r = await suspendUser(db, seed.user.id, seed.team.id, second.id);
		expect(r).not.toBeNull();
	});
});

describe('preferencesPatchSchema — palette whitelist must not drift from PALETTES', () => {
	it('should accept every canonical palette (regression: "orimora" was missing → 400)', () => {
		for (const palette of PALETTES) {
			const result = preferencesPatchSchema.safeParse({ palette });
			expect(result.success, `palette "${palette}" should be accepted`).toBe(true);
		}
	});

	it('should reject an unknown palette', () => {
		expect(preferencesPatchSchema.safeParse({ palette: 'no-such-palette' }).success).toBe(
			false
		);
	});
});
