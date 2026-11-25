/**
 * completeLogin — the shared last step of every sign-in besides the magic link.
 * Runs against the real schema.
 */
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Cookies } from '@sveltejs/kit';
import { completeLogin, mfaChallengePath } from './complete-login';
import { MFA_PENDING_COOKIE, readMfaPending } from './mfa-pending';
import { SESSION_COOKIE } from './session';
import { sessions } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { enrollTotp } from '../../../tests/helpers/mfa';

function cookieJar() {
	const values = new Map<string, string>();
	const cookies = {
		get: (name: string) => values.get(name),
		set: vi.fn((name: string, value: string) => void values.set(name, value)),
		delete: vi.fn((name: string) => void values.delete(name)),
	} as unknown as Cookies;
	return { cookies, values };
}

describe('completeLogin', () => {
	const { getDb } = useTestTransaction();

	async function sessionsOf(userId: string) {
		return getDb().select().from(sessions).where(eq(sessions.userId, userId));
	}

	it('should start a session carrying the auth method when the user has no TOTP', async () => {
		const { user } = await seedTestTeam(`cl-plain-${Date.now()}`, getDb());
		const { cookies, values } = cookieJar();

		const outcome = await completeLogin(getDb(), cookies, user, 'oauth_social');

		expect(outcome).toBe('session');
		expect(values.has(MFA_PENDING_COOKIE)).toBe(false);
		const rows = await sessionsOf(user.id);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(values.get(SESSION_COOKIE));
		expect(rows[0]?.authMethod).toBe('oauth_social');
	});

	it.each(['oauth_social', 'sso_no_mfa', 'magic_link'] as const)(
		'should hold back the session for a TOTP user signing in via %s',
		async (authMethod) => {
			const { user } = await seedTestTeam(`cl-totp-${authMethod}-${Date.now()}`, getDb());
			await enrollTotp(getDb(), user);
			const { cookies, values } = cookieJar();

			const outcome = await completeLogin(getDb(), cookies, user, authMethod);

			expect(outcome).toBe('mfa_pending');
			expect(values.has(SESSION_COOKIE)).toBe(false);
			expect(await sessionsOf(user.id)).toHaveLength(0);
			expect(readMfaPending(values.get(MFA_PENDING_COOKIE))).toEqual({
				userId: user.id,
				authMethod,
			});
		}
	);

	it.each(['sso', 'passkey'] as const)(
		'should not ask a TOTP user again when %s already proved a second factor',
		async (authMethod) => {
			const { user } = await seedTestTeam(`cl-strong-${authMethod}-${Date.now()}`, getDb());
			await enrollTotp(getDb(), user);
			const { cookies, values } = cookieJar();

			const outcome = await completeLogin(getDb(), cookies, user, authMethod);

			expect(outcome).toBe('session');
			expect(values.has(MFA_PENDING_COOKIE)).toBe(false);
			expect(await sessionsOf(user.id)).toHaveLength(1);
		}
	);
});

describe('mfaChallengePath', () => {
	it('should carry an already validated next path', () => {
		expect(mfaChallengePath('/doc/1?x=1')).toBe('/verify/totp?next=%2Fdoc%2F1%3Fx%3D1');
		expect(mfaChallengePath(null)).toBe('/verify/totp');
	});
});
