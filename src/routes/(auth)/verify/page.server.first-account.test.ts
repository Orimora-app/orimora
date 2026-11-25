/**
 * /verify and the first-account rule.
 *
 * Only a link issued with scripts/login-link.mjs may count as operator-issued
 * when the account is created, and a refused first account lands on the login
 * page with its own explanation.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

vi.mock('#lib/server/auth/magic-link.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/auth/magic-link.ts')>();
	return { ...actual, verifyMagicLink: vi.fn(), findOrCreateUser: vi.fn() };
});

import { load } from './+page.server';
import {
	FirstAccountRestrictedError,
	findOrCreateUser,
	verifyMagicLink,
} from '#lib/server/auth/magic-link.ts';

function verifyEvent() {
	const cookies = { set: vi.fn(), get: () => undefined };
	const event = {
		url: new URL('http://localhost/verify?token=abc'),
		locals: { db: {} },
		cookies,
		getClientAddress: () => '10.1.2.4',
	} as unknown as Parameters<typeof load>[0];
	return { event, cookies };
}

describe('/verify — first account', () => {
	beforeEach(() => {
		vi.mocked(findOrCreateUser).mockReset();
		vi.mocked(findOrCreateUser).mockRejectedValue(
			new FirstAccountRestrictedError('operator_only')
		);
	});

	it('passes a mailed link on as not operator-issued', async () => {
		vi.mocked(verifyMagicLink).mockResolvedValue({
			email: 'first@example.com',
			userId: null,
			isNewUser: true,
			issuedByOperator: false,
		});
		const { event, cookies } = verifyEvent();

		await expect(load(event)).rejects.toMatchObject({
			status: 303,
			location: '/login?error=first_account_restricted',
		});
		expect(findOrCreateUser).toHaveBeenCalledWith(event.locals.db, 'first@example.com', {
			operatorIssued: false,
		});
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('passes a link from the script on as operator-issued', async () => {
		vi.mocked(verifyMagicLink).mockResolvedValue({
			email: 'first@example.com',
			userId: null,
			isNewUser: true,
			issuedByOperator: true,
		});
		const { event } = verifyEvent();

		await expect(load(event)).rejects.toMatchObject({ status: 303 });
		expect(findOrCreateUser).toHaveBeenCalledWith(event.locals.db, 'first@example.com', {
			operatorIssued: true,
		});
	});
});
