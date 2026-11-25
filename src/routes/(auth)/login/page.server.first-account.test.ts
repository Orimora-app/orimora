/**
 * Login page while no account exists (first start).
 *
 * The page tells the operator how the first account is created, and the form
 * does not mail links to arbitrary addresses. With INITIAL_ADMIN_EMAIL set the
 * answer is the same for every address, so the form cannot be used to confirm
 * a guess of the named one; the address itself never reaches the client.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/config.ts')>()),
	isSmtpConfigured: vi.fn(() => true),
}));
vi.mock('#lib/server/email/delivery-status.ts', () => ({
	getMailDeliveryStatus: vi.fn(async () => 'ok'),
}));
vi.mock('#lib/server/services/users.ts', () => ({ hasAnyUser: vi.fn(async () => false) }));
vi.mock('#lib/server/auth/account-creation.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/auth/account-creation.ts')>()),
	getFirstAccountMode: vi.fn(),
}));
vi.mock('#lib/server/services/auth/sendMagicLink.ts', () => ({ sendMagicLink: vi.fn() }));
vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

import { actions, load } from './+page.server';
import {
	FirstAccountRestrictedError,
	getFirstAccountMode,
} from '#lib/server/auth/account-creation.ts';
import { hasAnyUser } from '#lib/server/services/users.ts';
import { sendMagicLink } from '#lib/server/services/auth/sendMagicLink.ts';

const NAMED = 'owner@example.com';
/** Minimal stand-in for the one count query the load runs. */
const db = { select: () => ({ from: () => ({ where: async () => [{ count: 0 }] }) }) };

async function loadPage(search = ''): Promise<Record<string, unknown>> {
	return (await load({
		locals: { db, user: null },
		url: new URL(`http://localhost/login${search}`),
	} as unknown as Parameters<typeof load>[0])) as Record<string, unknown>;
}

async function submit(email: string) {
	const body = new FormData();
	body.set('email', email);
	return actions.magicLink!({
		request: new Request('http://localhost/login?/magicLink', { method: 'POST', body }),
		locals: { db },
		cookies: { get: () => undefined },
		getClientAddress: () => '10.9.8.6',
	} as unknown as Parameters<NonNullable<typeof actions.magicLink>>[0]);
}

describe('login — first start', () => {
	beforeEach(() => {
		vi.mocked(hasAnyUser).mockResolvedValue(false);
		vi.mocked(getFirstAccountMode).mockResolvedValue('operator_only');
		vi.mocked(sendMagicLink).mockReset();
	});

	it('shows no first-start notice once accounts exist', async () => {
		vi.mocked(hasAnyUser).mockResolvedValue(true);

		expect((await loadPage()).firstStart).toBeNull();
	});

	it('tells an empty instance without the variable that only the script works', async () => {
		expect((await loadPage()).firstStart).toBe('operator_only');
	});

	it('reports the named-address mode without sending the address to the client', async () => {
		vi.mocked(getFirstAccountMode).mockResolvedValue({ mode: 'named_address', email: NAMED });

		const data = await loadPage();

		expect(data.firstStart).toBe('named_address');
		expect(JSON.stringify(data)).not.toContain(NAMED);
	});

	it('explains a refused first account that came back from /verify or SSO', async () => {
		const data = await loadPage('?error=first_account_restricted');

		expect(data.oauthErrorCode).toBe('first_account_restricted');
		expect(JSON.stringify(data)).not.toContain('@');
	});

	it('says plainly that no link was sent when only the script can create the account', async () => {
		vi.mocked(sendMagicLink).mockRejectedValue(
			new FirstAccountRestrictedError('operator_only')
		);

		const result = await submit('anyone@example.com');

		expect(result).toMatchObject({ status: 403, data: { firstAccountScriptOnly: true } });
		expect(result).not.toMatchObject({ success: true });
	});

	it('answers a wrong address exactly like the named one (no oracle)', async () => {
		vi.mocked(sendMagicLink).mockResolvedValueOnce(undefined);
		const right = await submit(NAMED);
		vi.mocked(sendMagicLink).mockRejectedValueOnce(
			new FirstAccountRestrictedError('named_address')
		);
		const wrong = await submit('guess@example.com');

		expect(right).toEqual({ success: true, email: NAMED });
		expect(wrong).toEqual({ success: true, email: 'guess@example.com' });
	});
});
