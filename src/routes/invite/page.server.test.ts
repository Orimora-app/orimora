/**
 * /invite — accepting an invitation must not be a way around TOTP.
 * Runs against the real schema.
 */
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('#lib/server/services/notify.ts', () => ({
	notify: vi.fn(async () => {}),
	notifyMany: vi.fn(async () => {}),
}));

import { actions } from './+page.server';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../tests/helpers/db';
import { enrollTotp } from '../../tests/helpers/mfa';
import { sessions, users } from '#lib/server/db/schema/index.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { createInvitation } from '#lib/server/services/invitations.ts';
import { MFA_PENDING_COOKIE, readMfaPending } from '#lib/server/auth/mfa-pending.ts';
import { SESSION_COOKIE } from '#lib/server/auth/session.ts';

describe('/invite accept', () => {
	const { getDb } = useTestTransaction();

	async function accept(token: string) {
		const set = vi.fn();
		const body = new FormData();
		body.set('token', token);
		let location: string | null = null;
		try {
			await actions.accept!({
				request: new Request('http://localhost/invite', { method: 'POST', body }),
				locals: { db: getDb(), user: null },
				cookies: { get: () => undefined, set, delete: vi.fn() },
			} as unknown as Parameters<NonNullable<typeof actions.accept>>[0]);
		} catch (thrown) {
			location = (thrown as { location?: string }).location ?? null;
			if (location === null) throw thrown;
		}
		const cookie = (name: string) =>
			set.mock.calls.find((call) => call[0] === name)?.[1] as string | undefined;
		return { location, cookie };
	}

	async function invited(label: string) {
		const db = getDb();
		const { team, user: inviter } = await seedTestTeam(`${label}-${Date.now()}`, db);
		const email = `${label}-${Date.now()}@invite.test`;
		const { token } = await createInvitation(db, team.id, inviter.id, email);
		return { team, email, token };
	}

	it('should sign a new account in directly', async () => {
		const { team, email, token } = await invited('inv-new');

		const { location, cookie } = await accept(token);

		expect(location).toBe('/home');
		const [user] = await getDb().select().from(users).where(eq(users.email, email));
		expect(user?.teamId).toBe(team.id);
		expect(cookie(SESSION_COOKIE)).toBeTruthy();
		expect(cookie(MFA_PENDING_COOKIE)).toBeUndefined();
	});

	it('should ask an existing account with TOTP for its second factor instead of a session', async () => {
		const { email, token } = await invited('inv-totp');
		const existing = takeFirst(
			await userRepository.create(getDb(), { email, name: 'Existing' })
		);
		await enrollTotp(getDb(), { id: existing.id, email });

		const { location, cookie } = await accept(token);

		expect(location).toBe('/verify/totp');
		expect(cookie(SESSION_COOKIE)).toBeUndefined();
		expect(readMfaPending(cookie(MFA_PENDING_COOKIE))).toEqual({
			userId: existing.id,
			authMethod: 'magic_link',
		});
		expect(
			await getDb().select().from(sessions).where(eq(sessions.userId, existing.id))
		).toHaveLength(0);
	});
});
