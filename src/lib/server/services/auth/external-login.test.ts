import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	CrossTenantAccountError,
	ExternalLoginError,
	emailTrust,
	issuerKeys,
	resolveExternalLogin,
} from './external-login';
import { userIdentities, users } from '$lib/server/db/schema';
import { config } from '$lib/server/config';
import { RegistrationDisabledError } from '$lib/server/auth/account-creation';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';

let sequence = 0;
/** The transaction spans the whole file, so every test gets its own provider and subject. */
function unique(label: string): string {
	sequence += 1;
	return `${label}-${Date.now()}-${sequence}`;
}

/**
 * Security tests for the one place that ties an external identity to an
 * account. They pin the cross-team guard (A3-H-1) and the rule that an address
 * opens an account once, to create the link, and never again.
 */
describe('resolveExternalLogin', () => {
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

	function login(input: {
		email: string | null;
		teamId?: string | null;
		issuerKey: string;
		subject: string;
		emailTrusted?: boolean;
	}) {
		return resolveExternalLogin(getDb(), {
			issuerKey: input.issuerKey,
			identity: { subject: input.subject, email: input.email, emailVerified: null },
			emailTrusted: input.emailTrusted ?? true,
			teamId: input.teamId ?? null,
		});
	}

	function refusal(promise: Promise<unknown>): Promise<unknown> {
		return promise.then(
			() => 'accepted',
			(err: unknown) => (err instanceof ExternalLoginError ? err.code : err)
		);
	}

	async function teamIdOf(userId: string): Promise<string | null> {
		const [row] = await getDb()
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		return row!.teamId;
	}

	async function linksOf(userId: string) {
		return getDb().select().from(userIdentities).where(eq(userIdentities.userId, userId));
	}

	describe('stable identity', () => {
		it('should link an existing account on the first sign-in from a trusted address', async () => {
			const { user: alice } = await seedTestTeam(unique('el-first'), getDb());
			const issuerKey = unique('issuer');

			const user = await login({ email: alice.email, issuerKey, subject: 'alice-sub' });

			expect(user.id).toBe(alice.id);
			const links = await linksOf(alice.id);
			expect(links).toHaveLength(1);
			expect(links[0]).toMatchObject({
				issuerKey,
				subject: 'alice-sub',
				emailAtLink: alice.email,
			});
		});

		it('should open the linked account whatever address the provider reports later', async () => {
			const { user: alice } = await seedTestTeam(unique('el-rename'), getDb());
			const { user: bob } = await seedTestTeam(unique('el-rename-bob'), getDb());
			const issuerKey = unique('issuer');
			await login({ email: alice.email, issuerKey, subject: 'alice-sub' });

			// The provider now reports Bob's address for Alice's subject, untrusted even.
			const user = await login({
				email: bob.email,
				issuerKey,
				subject: 'alice-sub',
				emailTrusted: false,
			});

			expect(user.id).toBe(alice.id);
			expect(await linksOf(bob.id)).toHaveLength(0);
		});

		it('should refuse another subject that claims the address of a linked account', async () => {
			const { user: alice } = await seedTestTeam(unique('el-reassigned'), getDb());
			const issuerKey = unique('issuer');
			await login({ email: alice.email, issuerKey, subject: 'alice-sub' });

			// The address was handed to someone else at the provider.
			const outcome = await refusal(
				login({ email: alice.email, issuerKey, subject: 'newcomer-sub' })
			);

			expect(outcome).toBe('identity_mismatch');
			expect((await linksOf(alice.id)).map((link) => link.subject)).toEqual(['alice-sub']);
		});

		it('should keep the identities of different providers apart', async () => {
			const { user: alice } = await seedTestTeam(unique('el-two'), getDb());

			await login({ email: alice.email, issuerKey: unique('issuer-a'), subject: 'same-sub' });
			const second = await login({
				email: alice.email,
				issuerKey: unique('issuer-b'),
				subject: 'same-sub',
			});

			expect(second.id).toBe(alice.id);
			expect(await linksOf(alice.id)).toHaveLength(2);
		});

		it('should be idempotent for the same subject', async () => {
			const { user: alice } = await seedTestTeam(unique('el-twice'), getDb());
			const issuerKey = unique('issuer');

			await login({ email: alice.email, issuerKey, subject: 'alice-sub' });
			await login({ email: alice.email, issuerKey, subject: 'alice-sub' });

			expect(await linksOf(alice.id)).toHaveLength(1);
		});
	});

	describe('address trust', () => {
		it('should not let an untrusted address pick an existing account', async () => {
			const { user: victim } = await seedTestTeam(unique('el-untrusted'), getDb());

			const outcome = await refusal(
				login({
					email: victim.email,
					issuerKey: unique('issuer'),
					subject: 'attacker-sub',
					emailTrusted: false,
				})
			);

			expect(outcome).toBe('oauth_email_unverified');
			expect(await linksOf(victim.id)).toHaveLength(0);
		});

		it('should not create an account from an untrusted address', async () => {
			const email = `${unique('untrusted-new')}@example.com`;

			const outcome = await refusal(
				login({ email, issuerKey: unique('issuer'), subject: 'sub', emailTrusted: false })
			);

			expect(outcome).toBe('oauth_email_unverified');
			expect(await getDb().select().from(users).where(eq(users.email, email))).toEqual([]);
		});

		it('should refuse a sign-in without any address when no link exists', async () => {
			const outcome = await refusal(
				login({ email: null, issuerKey: unique('issuer'), subject: 'sub' })
			);
			expect(outcome).toBe('oauth_email_unverified');
		});

		it('should require Google to verify the address and OIDC only not to deny it', () => {
			const identity = (emailVerified: boolean | null) => ({
				subject: 's',
				email: 'a@example.com',
				emailVerified,
			});
			expect(emailTrust.google(identity(true))).toBe(true);
			expect(emailTrust.google(identity(null))).toBe(false);
			expect(emailTrust.google(identity(false))).toBe(false);
			expect(emailTrust.oidc(identity(true))).toBe(true);
			expect(emailTrust.oidc(identity(null))).toBe(true);
			expect(emailTrust.oidc(identity(false))).toBe(false);
		});
	});

	describe('team binding (A3-H-1)', () => {
		it('should create a new user and bind them to the SSO team', async () => {
			const { team } = await seedTestTeam(unique('sso-new'), getDb());
			const email = `${unique('new')}@example.com`;

			const user = await login({
				email,
				teamId: team.id,
				issuerKey: unique('issuer'),
				subject: 'sub',
			});

			expect(await teamIdOf(user.id)).toBe(team.id);
		});

		it('should bind an existing team-less user to the SSO team', async () => {
			const { team } = await seedTestTeam(unique('sso-jit'), getDb());
			const email = `${unique('jit')}@example.com`;
			const [existing] = await getDb()
				.insert(users)
				.values({ email, name: 'JIT' })
				.returning({ id: users.id });

			const user = await login({
				email,
				teamId: team.id,
				issuerKey: unique('issuer'),
				subject: 'sub',
			});

			expect(user.id).toBe(existing!.id);
			expect(await teamIdOf(user.id)).toBe(team.id);
		});

		it('should allow an existing member of the same team', async () => {
			const { team, user: member } = await seedTestTeam(unique('sso-same'), getDb());

			const user = await login({
				email: member.email,
				teamId: team.id,
				issuerKey: unique('issuer'),
				subject: 'sub',
			});

			expect(user.id).toBe(member.id);
		});

		it('should refuse a user of another team, leave them where they are and record no link', async () => {
			const a = await seedTestTeam(unique('sso-a'), getDb());
			const b = await seedTestTeam(unique('sso-b'), getDb());

			// a.user belongs to team A; the provider is team B's.
			const err = await login({
				email: a.user.email,
				teamId: b.team.id,
				issuerKey: unique('issuer'),
				subject: 'sub',
			}).catch((e: unknown) => e);

			expect(err).toBeInstanceOf(CrossTenantAccountError);
			expect(await teamIdOf(a.user.id)).toBe(a.team.id);
			expect(await linksOf(a.user.id)).toHaveLength(0);
		});

		it('should only resolve the account for an instance-wide provider', async () => {
			const email = `${unique('global')}@example.com`;

			const user = await login({ email, issuerKey: unique('issuer'), subject: 'sub' });

			expect(await teamIdOf(user.id)).toBeNull();
		});
	});

	it('should create no account while registration is closed (the default)', async () => {
		const { team } = await seedTestTeam(unique('sso-closed'), getDb());
		const email = `${unique('closed')}@example.com`;
		mutableConfig.allowRegistration = registrationDefault;

		expect(registrationDefault).toBe(false);
		await expect(
			login({ email, teamId: team.id, issuerKey: unique('issuer'), subject: 'sub' })
		).rejects.toBeInstanceOf(RegistrationDisabledError);
		expect(await getDb().select().from(users).where(eq(users.email, email))).toEqual([]);
	});

	it('should name the trust anchor of each provider kind', () => {
		expect(issuerKeys.google()).toBe('google');
		expect(issuerKeys.envOidc('https://idp.example.com/')).toBe(
			'oidc-env:https://idp.example.com'
		);
		expect(issuerKeys.teamProvider('p-1')).toBe('idp:p-1');
	});
});
