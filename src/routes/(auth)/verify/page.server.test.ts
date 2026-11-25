/**
 * /verify with registration closed.
 *
 * A magic link for an address without an account must not end on a bare
 * "403 Forbidden": the load redirects to the login page, which explains the
 * closed registration in the user's language (same landing as the SSO
 * callbacks).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

vi.mock('#lib/server/auth/magic-link.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/auth/magic-link.ts')>();
	return {
		...actual,
		verifyMagicLink: vi.fn(async () => ({
			email: 'stranger@example.com',
			userId: null,
			isNewUser: true,
		})),
		findOrCreateUser: vi.fn(async () => {
			throw new actual.RegistrationDisabledError();
		}),
	};
});

import { load } from './+page.server';

function verifyEvent(search: string) {
	const cookies = { set: vi.fn(), get: () => undefined };
	const event = {
		url: new URL(`http://localhost/verify${search}`),
		locals: { db: {} },
		cookies,
		getClientAddress: () => '10.1.2.3',
	} as unknown as Parameters<typeof load>[0];
	return { event, cookies };
}

describe('/verify — registration closed', () => {
	it('redirects to the login page with the registration_disabled code', async () => {
		const { event, cookies } = verifyEvent('?token=abc');

		await expect(load(event)).rejects.toMatchObject({
			status: 303,
			location: '/login?error=registration_disabled',
		});
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('still rejects a request without a token with 400', async () => {
		const { event } = verifyEvent('');

		await expect(load(event)).rejects.toMatchObject({ status: 400 });
	});
});
