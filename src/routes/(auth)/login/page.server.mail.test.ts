/**
 * Login page when mail cannot be delivered.
 *
 * Sign-in is by magic link, so "no mail" must be said out loud: the form must
 * not answer "we sent you a link" on an instance that cannot send one, and a
 * fresh instance with a broken mail server tells its operator what is wrong.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/config.ts')>()),
	isSmtpConfigured: vi.fn(() => true),
}));
vi.mock('#lib/server/email/delivery-status.ts', () => ({
	getMailDeliveryStatus: vi.fn(async () => 'ok'),
}));
vi.mock('#lib/server/services/users.ts', () => ({ hasAnyUser: vi.fn(async () => true) }));
// First start has its own test file; here the instance only counts as empty.
vi.mock('#lib/server/auth/account-creation.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/auth/account-creation.ts')>()),
	getFirstAccountMode: vi.fn(async () => 'operator_only'),
}));
vi.mock('#lib/server/services/auth/sendMagicLink.ts', () => ({ sendMagicLink: vi.fn() }));
vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

import { actions, load } from './+page.server';
import { isSmtpConfigured } from '#lib/server/config.ts';
import { getMailDeliveryStatus } from '#lib/server/email/delivery-status.ts';
import { hasAnyUser } from '#lib/server/services/users.ts';
import { sendMagicLink } from '#lib/server/services/auth/sendMagicLink.ts';

/** Minimal stand-in for the one count query the load runs. */
const db = { select: () => ({ from: () => ({ where: async () => [{ count: 0 }] }) }) };

async function mailSignIn(): Promise<string> {
	const data = (await load({
		locals: { db, user: null },
		url: new URL('http://localhost/login'),
	} as unknown as Parameters<typeof load>[0])) as { mailSignIn: string };
	return data.mailSignIn;
}

describe('login — mail delivery state', () => {
	beforeEach(() => {
		vi.mocked(isSmtpConfigured).mockReturnValue(true);
		vi.mocked(hasAnyUser).mockResolvedValue(true);
		vi.mocked(getMailDeliveryStatus).mockResolvedValue('ok');
		vi.mocked(getMailDeliveryStatus).mockClear();
		vi.mocked(sendMagicLink).mockClear();
	});

	it('reports mail sign-in as available on a working instance without probing', async () => {
		expect(await mailSignIn()).toBe('available');
		expect(getMailDeliveryStatus).not.toHaveBeenCalled();
	});

	it('reports "unconfigured" whenever no mail server is set, accounts or not', async () => {
		vi.mocked(isSmtpConfigured).mockReturnValue(false);

		expect(await mailSignIn()).toBe('unconfigured');
	});

	it('reports an unreachable server only while no account exists', async () => {
		vi.mocked(getMailDeliveryStatus).mockResolvedValue('unreachable');

		expect(await mailSignIn()).toBe('available');

		vi.mocked(hasAnyUser).mockResolvedValue(false);
		expect(await mailSignIn()).toBe('unreachable');
	});

	it('does not claim a link was sent when no mail server is configured', async () => {
		vi.mocked(isSmtpConfigured).mockReturnValue(false);
		const body = new FormData();
		body.set('email', 'operator@example.com');

		const result = await actions.magicLink!({
			request: new Request('http://localhost/login?/magicLink', { method: 'POST', body }),
			locals: { db },
			cookies: { get: () => undefined },
			getClientAddress: () => '10.9.8.7',
		} as unknown as Parameters<NonNullable<typeof actions.magicLink>>[0]);

		expect(result).toMatchObject({ status: 503, data: { mailUnavailable: true } });
		expect(sendMagicLink).not.toHaveBeenCalled();
	});
});
