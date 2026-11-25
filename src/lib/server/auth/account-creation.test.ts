/**
 * The first-account rule (audit/2026-11-22-mfa-recovery-erstkonto-design.md, B2).
 *
 * While no account exists, the first one can only be created for the address
 * in INITIAL_ADMIN_EMAIL, or, without that variable, through a link the
 * operator issued with scripts/login-link.mjs. The rule has to hold on every
 * path that can insert a user, so each of them is exercised here against the
 * real schema. "No account exists" is simulated by stubbing the one query that
 * answers it: the test database is shared and never empty.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { eq } from 'drizzle-orm';
import {
	FirstAccountRestrictedError,
	RegistrationDisabledError,
	assertFirstAccountAllowed,
	getFirstAccountMode,
	isFirstAccountAllowed,
} from './account-creation';
import { findOrCreateUser } from './magic-link';
import { config } from '#lib/server/config.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { resolveExternalLogin } from '#lib/server/services/auth/external-login.ts';
import { sendMagicLink } from '#lib/server/services/auth/sendMagicLink.ts';
import { acceptInvitation, createInvitation } from '#lib/server/services/invitations.ts';
import { provisionUser } from '#lib/server/scim/users.ts';
import { magicLinkTokens, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

const mutableConfig = config as { initialAdminEmail: string; allowRegistration: boolean };
const original = {
	initialAdminEmail: config.initialAdminEmail,
	allowRegistration: config.allowRegistration,
};

let counter = 0;
const freshEmail = (label: string) => `${label}-${Date.now()}-${++counter}@first.example.com`;

/** A first sign-in through an instance-wide provider that vouches for the address. */
function externalLogin(db: Parameters<typeof resolveExternalLogin>[0], email: string) {
	return resolveExternalLogin(db, {
		issuerKey: `test:${email}`,
		identity: { subject: `sub:${email}`, email, emailVerified: true },
		emailTrusted: true,
		team: null,
	});
}

describe('isFirstAccountAllowed (pure rule)', () => {
	it('lets only an operator-issued link through when no address is named', () => {
		expect(isFirstAccountAllowed('operator_only', 'a@example.com', {})).toBe(false);
		expect(
			isFirstAccountAllowed('operator_only', 'a@example.com', { operatorIssued: true })
		).toBe(true);
	});

	it('lets only the named address through, by mail or by operator link', () => {
		const named = { mode: 'named_address', email: 'admin@example.com' } as const;

		expect(isFirstAccountAllowed(named, 'admin@example.com', {})).toBe(true);
		expect(isFirstAccountAllowed(named, 'other@example.com', {})).toBe(false);
		expect(isFirstAccountAllowed(named, 'other@example.com', { operatorIssued: true })).toBe(
			false
		);
	});

	it('compares the address normalised (case and surrounding spaces)', () => {
		const named = { mode: 'named_address', email: 'admin@example.com' } as const;

		expect(isFirstAccountAllowed(named, '  Admin@Example.COM ', {})).toBe(true);
	});

	it('never names the expected address in the error', () => {
		const err = new FirstAccountRestrictedError('named_address');

		expect(err).toBeInstanceOf(RegistrationDisabledError);
		expect(err.message).not.toContain('@');
	});
});

describe('first-account rule on every path that creates a user', () => {
	const { getDb } = useTestTransaction();

	beforeEach(() => {
		// The instance looks empty to the rule; everything else hits the real schema.
		vi.spyOn(userRepository, 'hasAny').mockResolvedValue(false);
		mutableConfig.initialAdminEmail = '';
		mutableConfig.allowRegistration = true;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		mutableConfig.initialAdminEmail = original.initialAdminEmail;
		mutableConfig.allowRegistration = original.allowRegistration;
	});

	async function exists(email: string): Promise<boolean> {
		const rows = await getDb()
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, email));
		return rows.length > 0;
	}

	describe('without INITIAL_ADMIN_EMAIL', () => {
		it('reports the mode "operator_only"', async () => {
			expect(await getFirstAccountMode(getDb())).toBe('operator_only');
		});

		it('refuses a mailed magic link and social sign-in (findOrCreateUser)', async () => {
			const email = freshEmail('mail');

			await expect(findOrCreateUser(getDb(), email)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			expect(await exists(email)).toBe(false);
		});

		it('refuses even with registration open: the flag does not bypass the rule', async () => {
			mutableConfig.allowRegistration = true;
			const email = freshEmail('open');

			await expect(
				findOrCreateUser(getDb(), email, { displayName: 'Racer' })
			).rejects.toBeInstanceOf(FirstAccountRestrictedError);
			expect(await exists(email)).toBe(false);
		});

		it('creates the account for a link the operator issued', async () => {
			const email = freshEmail('operator');

			const user = await findOrCreateUser(getDb(), email, { operatorIssued: true });

			expect(user.id).toBeTruthy();
			expect(await exists(email)).toBe(true);
		});

		it('refuses external sign-in (resolveExternalLogin)', async () => {
			const email = freshEmail('sso');

			await expect(externalLogin(getDb(), email)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			expect(await exists(email)).toBe(false);
		});

		it('refuses an invitation and leaves it claimable', async () => {
			const db = getDb();
			const { team, user } = await seedTestTeam('first-invite-' + Date.now(), db);
			const email = freshEmail('invite');
			const invite = await createInvitation(db, team.id, user.id, email);

			await expect(acceptInvitation(db, invite.token)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			expect(await exists(email)).toBe(false);

			vi.mocked(userRepository.hasAny).mockResolvedValue(true);
			expect(await acceptInvitation(db, invite.token)).toBeTruthy();
		});

		it('refuses SCIM provisioning', async () => {
			const db = getDb();
			const { team } = await seedTestTeam('first-scim-' + Date.now(), db);
			const email = freshEmail('scim');

			await expect(provisionUser(db, team.id, { userName: email })).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			expect(await exists(email)).toBe(false);
		});

		it('sends no sign-in mail and stores no token', async () => {
			const db = getDb();
			const email = freshEmail('send');
			const queueEmail = vi.fn(async (_to: string) => {});

			await expect(
				sendMagicLink({ db, queueEmail }, { email, locale: 'en' })
			).rejects.toBeInstanceOf(FirstAccountRestrictedError);

			expect(queueEmail).not.toHaveBeenCalled();
			const tokens = await db
				.select({ id: magicLinkTokens.id })
				.from(magicLinkTokens)
				.where(eq(magicLinkTokens.email, email));
			expect(tokens).toEqual([]);
		});
	});

	describe('with INITIAL_ADMIN_EMAIL', () => {
		let named: string;

		beforeEach(() => {
			named = freshEmail('named');
			// As an operator would type it: the config normalises on load.
			mutableConfig.initialAdminEmail = named;
		});

		it('reports the named address as mode, normalised', async () => {
			mutableConfig.initialAdminEmail = `  ${named.toUpperCase()} `;

			expect(await getFirstAccountMode(getDb())).toEqual({
				mode: 'named_address',
				email: named,
			});
		});

		it('creates the account for the named address, written differently', async () => {
			const user = await findOrCreateUser(getDb(), `  ${named.toUpperCase()}  `);

			expect(user.id).toBeTruthy();
			expect(await exists(named)).toBe(true);
		});

		it('refuses every other address, also through an operator link', async () => {
			const other = freshEmail('other');

			await expect(findOrCreateUser(getDb(), other)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			await expect(
				findOrCreateUser(getDb(), other, { operatorIssued: true })
			).rejects.toBeInstanceOf(FirstAccountRestrictedError);
			expect(await exists(other)).toBe(false);
		});

		it('refuses SSO, invitation and SCIM for another address', async () => {
			const db = getDb();
			const { team, user } = await seedTestTeam('named-paths-' + Date.now(), db);
			const sso = freshEmail('sso');
			const invited = freshEmail('invite');
			const scim = freshEmail('scim');
			const invite = await createInvitation(db, team.id, user.id, invited);

			await expect(externalLogin(db, sso)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			await expect(acceptInvitation(db, invite.token)).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			await expect(provisionUser(db, team.id, { userName: scim })).rejects.toBeInstanceOf(
				FirstAccountRestrictedError
			);
			expect(await exists(sso)).toBe(false);
			expect(await exists(invited)).toBe(false);
			expect(await exists(scim)).toBe(false);
		});

		it('mails a link to the named address only', async () => {
			const db = getDb();
			const queueEmail = vi.fn(async (_to: string) => {});

			await sendMagicLink({ db, queueEmail }, { email: named, locale: 'en' });
			await expect(
				sendMagicLink({ db, queueEmail }, { email: freshEmail('other'), locale: 'en' })
			).rejects.toBeInstanceOf(FirstAccountRestrictedError);

			expect(queueEmail).toHaveBeenCalledTimes(1);
			expect(queueEmail.mock.calls[0]?.[0]).toBe(named);
		});
	});

	describe('once an account exists', () => {
		beforeEach(() => {
			vi.mocked(userRepository.hasAny).mockResolvedValue(true);
			mutableConfig.initialAdminEmail = freshEmail('named');
		});

		it('no longer applies: the variable grants nothing and blocks nothing', async () => {
			expect(await getFirstAccountMode(getDb())).toBeNull();
			await expect(
				assertFirstAccountAllowed(getDb(), freshEmail('anyone'))
			).resolves.toBeUndefined();
		});

		it('leaves new accounts to ALLOW_REGISTRATION, the named address included', async () => {
			const db = getDb();
			await seedTestTeam('existing-' + Date.now(), db);
			mutableConfig.allowRegistration = false;

			const err = await findOrCreateUser(db, config.initialAdminEmail).catch((e) => e);

			expect(err).toBeInstanceOf(RegistrationDisabledError);
			expect(err).not.toBeInstanceOf(FirstAccountRestrictedError);
		});
	});
});

describe('user inserts stay behind the rule', () => {
	/** Production files that call the two insert methods of the user repository. */
	function filesInsertingUsers(dir: string, found: string[] = []): string[] {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name !== 'tests' && entry.name !== 'paraglide') {
					filesInsertingUsers(path, found);
				}
			} else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
				const source = readFileSync(path, 'utf8');
				if (/userRepository\s*\.\s*(insert|create)\s*\(/.test(source)) {
					found.push(relative(process.cwd(), path));
				}
			}
		}
		return found;
	}

	it('only the two guarded functions insert a user', () => {
		// A new entry here needs the first-account rule (assertFirstAccountAllowed).
		expect(filesInsertingUsers('src').sort()).toEqual([
			'src/lib/server/auth/account-creation.ts',
			'src/lib/server/auth/magic-link.ts',
		]);
	});
});
