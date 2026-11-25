/**
 * POST /api/users.resetMfa — the admin reset of a member's second factor
 * (audit/2026-11-22-mfa-recovery-erstkonto-design.md, A1).
 *
 * Route-level rules against the real schema: the team owner is protected from
 * other admins, the admin needs a second factor of their own and a fresh
 * step-up, and the member is mailed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as OTPAuth from 'otpauth';
import { eq } from 'drizzle-orm';

vi.mock('#lib/server/queues/index.ts', () => ({ queueEmail: vi.fn(async () => {}) }));

import { POST } from './+server';
import { queueEmail } from '#lib/server/queues/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { mfaTotp, teams, users, webauthnCredentials } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { confirmEnrollment, isMfaEnabled, startEnrollment } from '#lib/server/services/mfa.ts';
import { STEP_UP_COOKIE, signStepUp } from '#lib/server/auth/step-up.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

type Db = ReturnType<ReturnType<typeof useTestTransaction>['getDb']>;
const SESSION_ID = 'sess-reset-mfa';
let counter = 0;

describe('POST /api/users.resetMfa (A1)', () => {
	const { getDb } = useTestTransaction();

	beforeEach(() => vi.mocked(queueEmail).mockClear());

	async function enrolTotp(db: Db, user: { id: string; email: string }) {
		await startEnrollment(db, user.id, user.email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		const code = new OTPAuth.TOTP({
			issuer: 'Orimora',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			secret: OTPAuth.Secret.fromBase32(secret),
		}).generate();
		await confirmEnrollment(db, user.id, code);
	}

	/** Owner, a second admin and a member; the owner and the member have TOTP. */
	async function seed() {
		const db = getDb();
		const suffix = `reset-route-${Date.now()}-${++counter}`;
		const { team, user: owner } = await seedTestTeam(suffix, db);
		await db.update(teams).set({ ownerUserId: owner.id }).where(eq(teams.id, team.id));
		const [admin] = await db
			.insert(users)
			.values({ email: `admin-${suffix}@example.com`, name: 'Admin', teamId: team.id })
			.returning();
		const [member] = await db
			.insert(users)
			.values({ email: `member-${suffix}@example.com`, name: 'Member', teamId: team.id })
			.returning();
		await enrolTotp(db, owner);
		await enrolTotp(db, member!);
		return { db, team, owner, admin: admin!, member: member! };
	}

	function call(
		db: Db,
		actor: { id: string; teamId: string | null; email: string },
		targetUserId: string,
		opts: { steppedUp?: boolean; capabilities?: Capability[] } = {}
	) {
		const cookie = opts.steppedUp ? signStepUp(SESSION_ID, 'passkey') : undefined;
		return POST({
			locals: {
				db,
				user: {
					id: actor.id,
					teamId: actor.teamId,
					email: actor.email,
					isSystemAdmin: false,
				},
				session: { id: SESSION_ID, userId: actor.id },
				capabilities: new Set<Capability>(opts.capabilities ?? ['member.suspend']),
			},
			request: new Request('http://localhost/api/users.resetMfa', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ userId: targetUserId }),
			}),
			cookies: { get: (name: string) => (name === STEP_UP_COOKIE ? cookie : undefined) },
			getClientAddress: () => '203.0.113.20',
		} as never);
	}

	async function addPasskey(db: Db, userId: string) {
		await db
			.insert(webauthnCredentials)
			.values({ userId, credentialId: `cred-${userId}`, publicKey: 'pk' });
	}

	it('refuses an admin without a second factor, with a reason the page can explain', async () => {
		const { db, admin, member } = await seed();

		const res = await call(db, admin, member.id);

		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({
			ok: false,
			details: { reason: 'actor_factor_required' },
		});
		expect(await isMfaEnabled(db, member.id)).toBe(true);
		expect(queueEmail).not.toHaveBeenCalled();
	});

	it('asks an admin with a factor for a fresh step-up first', async () => {
		const { db, admin, member } = await seed();
		await addPasskey(db, admin.id);

		await expect(call(db, admin, member.id)).rejects.toMatchObject({
			status: 403,
			body: { code: 'step_up_required' },
		});
		expect(await isMfaEnabled(db, member.id)).toBe(true);
	});

	it('protects the team owner from another admin, step-up or not', async () => {
		const { db, owner, admin } = await seed();
		await addPasskey(db, admin.id);

		const res = await call(db, admin, owner.id, { steppedUp: true });

		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ details: { reason: 'owner_protected' } });
		expect(await isMfaEnabled(db, owner.id)).toBe(true);
		expect(queueEmail).not.toHaveBeenCalled();
	});

	it('refuses a caller without the member-management capability', async () => {
		const { db, admin, member } = await seed();
		await addPasskey(db, admin.id);

		const res = await call(db, admin, member.id, { steppedUp: true, capabilities: [] });

		expect(res.status).toBe(403);
		expect(await isMfaEnabled(db, member.id)).toBe(true);
	});

	it('resets the member and mails them in their language', async () => {
		const { db, admin, member } = await seed();
		await addPasskey(db, admin.id);
		await db.update(users).set({ locale: 'de' }).where(eq(users.id, member.id));

		const res = await call(db, admin, member.id, { steppedUp: true });

		expect(res.status).toBe(200);
		expect(await isMfaEnabled(db, member.id)).toBe(false);
		expect(queueEmail).toHaveBeenCalledTimes(1);
		const [to, subject] = vi.mocked(queueEmail).mock.calls[0]!;
		expect(to).toBe(member.email);
		expect(subject).toContain('zweiter Faktor');
	});
});
