import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
	CrossTenantAccountError,
	ExternalLoginError,
	emailTrust,
	issuerKeys,
	resolveExternalLogin,
	type TeamSignInContext,
} from './external-login';
import { groupMemberships, groups, userIdentities, users } from '#lib/server/db/schema/index.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';
import { config } from '#lib/server/config.ts';
import { RegistrationDisabledError } from '#lib/server/auth/account-creation.ts';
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
		team?: Partial<TeamSignInContext> & { teamId: string };
		issuerKey: string;
		subject: string;
		emailTrusted?: boolean;
	}) {
		return resolveExternalLogin(getDb(), {
			issuerKey: input.issuerKey,
			identity: { subject: input.subject, email: input.email, emailVerified: null },
			emailTrusted: input.emailTrusted ?? true,
			// A team's provider that vouches for the address's own domain and
			// creates accounts, unless the test says otherwise.
			team: input.team
				? {
						allowedDomains: input.email ? [input.email.split('@')[1]!] : null,
						autoProvision: true,
						defaultGroup: 'Viewers',
						...input.team,
					}
				: null,
		});
	}

	async function groupNamesOf(userId: string, teamId: string): Promise<string[]> {
		const rows = await getDb()
			.select({ name: groups.name })
			.from(groupMemberships)
			.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
			.where(and(eq(groupMemberships.userId, userId), eq(groups.teamId, teamId)));
		return rows.map((row) => row.name);
	}

	/** A team with its system groups, as `provisionTeam` creates it. */
	async function teamWithGroups(label: string) {
		const seeded = await seedTestTeam(unique(label), getDb());
		await bootstrapTeamGroups(getDb(), seeded.team.id);
		return seeded;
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

	describe('team provider', () => {
		it('should create an account in the team and its default group when set to', async () => {
			const { team } = await teamWithGroups('sso-new');
			const email = `${unique('new')}@example.com`;
			// Closed registration does not stop a team's provider that creates accounts.
			mutableConfig.allowRegistration = false;

			const user = await login({
				email,
				team: { teamId: team.id, defaultGroup: 'Members' },
				issuerKey: unique('issuer'),
				subject: 'sub',
			});

			expect(await teamIdOf(user.id)).toBe(team.id);
			expect(await groupNamesOf(user.id, team.id)).toEqual(['Members']);
		});

		it('should create no account when the provider is not set to, even with open registration', async () => {
			const { team } = await teamWithGroups('sso-noauto');
			const email = `${unique('noauto')}@example.com`;
			mutableConfig.allowRegistration = true;

			await expect(
				login({
					email,
					team: { teamId: team.id, autoProvision: false },
					issuerKey: unique('issuer'),
					subject: 'sub',
				})
			).rejects.toBeInstanceOf(RegistrationDisabledError);
			expect(await getDb().select().from(users).where(eq(users.email, email))).toEqual([]);
		});

		it('should bind an existing team-less user to the team and give them the default group', async () => {
			const { team } = await teamWithGroups('sso-jit');
			const email = `${unique('jit')}@example.com`;
			const [existing] = await getDb()
				.insert(users)
				.values({ email, name: 'JIT' })
				.returning({ id: users.id });

			const user = await login({
				email,
				team: { teamId: team.id, autoProvision: false },
				issuerKey: unique('issuer'),
				subject: 'sub',
			});

			expect(user.id).toBe(existing!.id);
			expect(await teamIdOf(user.id)).toBe(team.id);
			expect(await groupNamesOf(user.id, team.id)).toEqual(['Viewers']);
		});

		it('should leave the groups of an existing member alone', async () => {
			const { team, user: member } = await teamWithGroups('sso-same');
			const before = await groupNamesOf(member.id, team.id);

			const user = await login({
				email: member.email,
				team: { teamId: team.id, defaultGroup: 'Editors' },
				issuerKey: unique('issuer'),
				subject: 'sub',
			});
			// A second sign-in must not add a group either.
			await login({
				email: member.email,
				team: { teamId: team.id, defaultGroup: 'Editors' },
				issuerKey: unique('issuer-again'),
				subject: 'sub',
			});

			expect(user.id).toBe(member.id);
			const after = await groupNamesOf(member.id, team.id);
			expect(after).toEqual(before.length > 0 ? before : ['Editors']);
		});

		it('should refuse a user of another team, leave them where they are and record no link', async () => {
			const a = await teamWithGroups('sso-a');
			const b = await teamWithGroups('sso-b');

			// a.user belongs to team A; the provider is team B's.
			const err = await login({
				email: a.user.email,
				team: { teamId: b.team.id },
				issuerKey: unique('issuer'),
				subject: 'sub',
			}).catch((e: unknown) => e);

			expect(err).toBeInstanceOf(CrossTenantAccountError);
			expect(await teamIdOf(a.user.id)).toBe(a.team.id);
			expect(await linksOf(a.user.id)).toHaveLength(0);
			expect(await groupNamesOf(a.user.id, b.team.id)).toEqual([]);
		});

		it.each([
			['an address outside the provider’s domains', ['other.example']],
			['any address when the provider has no domains', null],
			['any address when the list is empty', []],
		])('should refuse %s', async (_label, allowedDomains) => {
			const { team, user: member } = await teamWithGroups('sso-domain');

			const outcome = await refusal(
				login({
					email: member.email,
					team: { teamId: team.id, allowedDomains },
					issuerKey: unique('issuer'),
					subject: 'sub',
				})
			);

			expect(outcome).toBe('oauth_domain');
			expect(await linksOf(member.id)).toHaveLength(0);
		});

		it('should refuse a team provider that reports no address, linked or not', async () => {
			const { team, user: member } = await teamWithGroups('sso-noaddress');
			const issuerKey = unique('issuer');
			await login({
				email: member.email,
				team: { teamId: team.id },
				issuerKey,
				subject: 'sub',
			});

			const outcome = await refusal(
				login({ email: null, team: { teamId: team.id }, issuerKey, subject: 'sub' })
			);

			expect(outcome).toBe('oauth_domain');
		});
	});

	describe('instance-wide provider', () => {
		it('should only resolve the account, without a team', async () => {
			const email = `${unique('global')}@example.com`;

			const user = await login({ email, issuerKey: unique('issuer'), subject: 'sub' });

			expect(await teamIdOf(user.id)).toBeNull();
		});

		it('should create no account while registration is closed (the default)', async () => {
			const email = `${unique('closed')}@example.com`;
			mutableConfig.allowRegistration = registrationDefault;

			expect(registrationDefault).toBe(false);
			await expect(
				login({ email, issuerKey: unique('issuer'), subject: 'sub' })
			).rejects.toBeInstanceOf(RegistrationDisabledError);
			expect(await getDb().select().from(users).where(eq(users.email, email))).toEqual([]);
		});
	});

	it('should name the trust anchor of each provider kind', () => {
		expect(issuerKeys.google()).toBe('google');
		expect(issuerKeys.envOidc('https://idp.example.com/')).toBe(
			'oidc-env:https://idp.example.com'
		);
		expect(issuerKeys.teamProvider('p-1')).toBe('idp:p-1');
	});
});
