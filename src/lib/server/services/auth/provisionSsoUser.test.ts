import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { provisionSsoUser, CrossTenantAccountError } from './provisionSsoUser';
import { users } from '$lib/server/db/schema';
import { config } from '$lib/server/config';
import { RegistrationDisabledError } from '$lib/server/auth/account-creation';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';

/**
 * Characterization + security tests for the shared SSO provisioning logic
 * (A3-H-1). These pin the cross-tenant-takeover guard so the OIDC and SAML
 * callbacks can both delegate to it without drifting.
 */
describe('provisionSsoUser (A3-H-1)', () => {
	const { getDb } = useTestTransaction();

	// Just-in-time accounts are a form of registration. It is closed by default,
	// so the tests that create an account open it explicitly.
	const mutableConfig = config as { allowRegistration: boolean };
	const registrationDefault = config.allowRegistration;
	beforeEach(() => {
		mutableConfig.allowRegistration = true;
	});
	afterEach(() => {
		mutableConfig.allowRegistration = registrationDefault;
	});

	async function teamIdOf(db: ReturnType<typeof getDb>, userId: string): Promise<string | null> {
		const [row] = await db
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		return row!.teamId;
	}

	it('creates a new user and JIT-binds them to the SSO team', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('sso-new-' + Date.now(), db);
		const email = `new-${Date.now()}@example.com`;

		const user = await provisionSsoUser(db, { email, teamId: team.id });

		expect(user.id).toBeTruthy();
		expect(await teamIdOf(db, user.id)).toBe(team.id);
	});

	it('JIT-binds an existing team-less user to the SSO team', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('sso-jit-' + Date.now(), db);
		const email = `jit-${Date.now()}@example.com`;
		const [u] = await db
			.insert(users)
			.values({ email, name: 'JIT' })
			.returning({ id: users.id });
		expect(await teamIdOf(db, u!.id)).toBeNull();

		const user = await provisionSsoUser(db, { email, teamId: team.id });

		expect(user.id).toBe(u!.id);
		expect(await teamIdOf(db, user.id)).toBe(team.id);
	});

	it('allows an existing member of the SAME team', async () => {
		const db = getDb();
		const { team, user: member } = await seedTestTeam('sso-same-' + Date.now(), db);

		const user = await provisionSsoUser(db, { email: member.email, teamId: team.id });

		expect(user.id).toBe(member.id);
		expect(await teamIdOf(db, user.id)).toBe(team.id);
	});

	it('REFUSES a user who already belongs to ANOTHER team (A3-H-1) and does not reassign them', async () => {
		const db = getDb();
		const a = await seedTestTeam('sso-a-' + Date.now(), db);
		const b = await seedTestTeam('sso-b-' + Date.now(), db);

		// a.user belongs to team A; the SSO provider is team B.
		const err = await provisionSsoUser(db, { email: a.user.email, teamId: b.team.id }).catch(
			(e: unknown) => e
		);

		expect(err).toBeInstanceOf(CrossTenantAccountError);
		// The victim is NOT moved to team B.
		expect(await teamIdOf(db, a.user.id)).toBe(a.team.id);
	});

	it('creates no account while registration is closed (the default)', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('sso-closed-' + Date.now(), db);
		const email = `closed-${Date.now()}@example.com`;
		mutableConfig.allowRegistration = registrationDefault;

		expect(registrationDefault).toBe(false);
		await expect(provisionSsoUser(db, { email, teamId: team.id })).rejects.toBeInstanceOf(
			RegistrationDisabledError
		);
		const rows = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
		expect(rows).toEqual([]);
	});

	it('with teamId null only find-or-creates (no binding, no guard)', async () => {
		const db = getDb();
		const email = `global-${Date.now()}@example.com`;

		const user = await provisionSsoUser(db, { email, teamId: null });

		expect(user.id).toBeTruthy();
		expect(await teamIdOf(db, user.id)).toBeNull();
	});
});
