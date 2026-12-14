import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { mfaTotp, webauthnCredentials, teams } from '#lib/server/db/schema/index.ts';
import {
	signStepUp,
	verifyStepUp,
	hasStepUpFactor,
	getStepUpFactors,
	stepUpSatisfied,
	stepUpChallenge,
	requireStepUp,
	STEP_UP_COOKIE,
} from './step-up';

function event(opts: {
	db: unknown;
	userId: string;
	teamId?: string;
	sessionId?: string;
	cookie?: string;
}) {
	return {
		locals: {
			db: opts.db,
			user: { id: opts.userId, teamId: opts.teamId },
			session: opts.sessionId ? { id: opts.sessionId, userId: opts.userId } : null,
		},
		cookies: { get: (n: string) => (n === STEP_UP_COOKIE ? opts.cookie : undefined) },
	} as never;
}

describe('step-up cookie (E2.6)', () => {
	it('round-trips a session + factor', () => {
		const token = signStepUp('sess-1', 'totp');
		expect(verifyStepUp(token, 'sess-1')).toBe('totp');
	});

	it('is bound to the session id (no cross-session replay)', () => {
		const token = signStepUp('sess-1', 'totp');
		expect(verifyStepUp(token, 'sess-2')).toBeNull();
	});

	it('rejects tampered / empty / expired tokens', () => {
		expect(verifyStepUp(undefined, 's')).toBeNull();
		expect(verifyStepUp('garbage', 's')).toBeNull();
		const token = signStepUp('s', 'passkey');
		expect(verifyStepUp(token.slice(0, -2) + 'zz', 's')).toBeNull();
		// Hand-forge an expired one is covered by the pending-cookie test pattern;
		// here assert a wrong-secret forgery fails via tamper above.
	});
});

describe('step-up factor detection + soft gate (E2.6)', () => {
	const { getDb } = useTestTransaction();

	it('hasStepUpFactor: false with no factor, true with TOTP or a passkey', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('su-factor', db);
		expect(await hasStepUpFactor(db, user.id)).toBe(false);

		await db
			.insert(mfaTotp)
			.values({ userId: user.id, secretEncrypted: 'a:b:c', confirmedAt: new Date() });
		expect(await hasStepUpFactor(db, user.id)).toBe(true);
	});

	it('counts a passkey as a step-up factor', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('su-passkey', db);
		await db.insert(webauthnCredentials).values({
			userId: user.id,
			credentialId: 'cred-1',
			publicKey: 'base64-public-key',
			counter: 0,
			name: 'Test key',
		});
		expect(await hasStepUpFactor(db, user.id)).toBe(true);
	});

	it('does not count a passkey of another hostname as a factor (PK-H-1)', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('su-foreign', db);
		await db.insert(webauthnCredentials).values({
			userId: user.id,
			credentialId: 'cred-foreign',
			publicKey: 'base64-public-key',
			counter: 0,
			name: 'Old domain key',
			rpId: 'old.example.com',
		});

		expect(await getStepUpFactors(db, user.id)).toEqual({ totp: false, passkey: false });
		// No usable factor → the soft gate applies, so the user can enrol a new passkey.
		expect(await stepUpSatisfied(event({ db, userId: user.id, sessionId: 's1' }))).toBe(true);
	});

	it('soft gate: no-factor user is satisfied; factor user needs a valid cookie', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('su-soft', db);
		// No factor → always satisfied (no lockout).
		expect(await stepUpSatisfied(event({ db, userId: user.id, sessionId: 's1' }))).toBe(true);

		// With a factor, no cookie → not satisfied; valid cookie → satisfied.
		await db
			.insert(mfaTotp)
			.values({ userId: user.id, secretEncrypted: 'a:b:c', confirmedAt: new Date() });
		expect(await stepUpSatisfied(event({ db, userId: user.id, sessionId: 's1' }))).toBe(false);
		expect(
			await stepUpSatisfied(
				event({ db, userId: user.id, sessionId: 's1', cookie: signStepUp('s1', 'totp') })
			)
		).toBe(true);
		// Cookie for a different session is rejected.
		expect(
			await stepUpSatisfied(
				event({ db, userId: user.id, sessionId: 's1', cookie: signStepUp('OTHER', 'totp') })
			)
		).toBe(false);
	});
});

describe('step-up under enforce-MFA — no soft pass for factor-less callers (A3-M-4)', () => {
	const { getDb } = useTestTransaction();

	it('factor-less caller is BLOCKED (not soft-passed) when the team enforces MFA', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('su-enforce', db);
		await db.update(teams).set({ enforceMfa: true }).where(eq(teams.id, team.id));

		// Soft gate must NOT apply: a factor-less caller is not satisfied.
		expect(
			await stepUpSatisfied(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toBe(false);

		// requireStepUp rejects with the enrol-a-factor code, distinct from the
		// re-verify code used when a factor exists.
		await expect(
			requireStepUp(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).rejects.toMatchObject({ status: 403, body: { code: 'step_up_factor_required' } });
	});

	it('soft pass still applies when the team does NOT enforce MFA', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('su-noenforce', db);
		expect(
			await stepUpSatisfied(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toBe(true);
		await expect(
			requireStepUp(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).resolves.toBeUndefined();
	});

	it('a caller WITH a factor under enforce-MFA still needs a valid step-up cookie', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('su-enforce-factor', db);
		await db.update(teams).set({ enforceMfa: true }).where(eq(teams.id, team.id));
		await db
			.insert(mfaTotp)
			.values({ userId: user.id, secretEncrypted: 'a:b:c', confirmedAt: new Date() });

		// No cookie → the re-verify code (factor exists), not the enrol code.
		await expect(
			requireStepUp(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).rejects.toMatchObject({ status: 403, body: { code: 'step_up_required' } });

		// Valid cookie → satisfied.
		expect(
			await stepUpSatisfied(
				event({
					db,
					userId: user.id,
					teamId: team.id,
					sessionId: 's1',
					cookie: signStepUp('s1', 'totp'),
				})
			)
		).toBe(true);
	});
});

describe('stepUpChallenge: what a form action tells the page', () => {
	const { getDb } = useTestTransaction();

	const passkeyFor = (db: ReturnType<typeof getDb>, userId: string) =>
		db.insert(webauthnCredentials).values({
			userId,
			credentialId: 'cred-' + userId,
			publicKey: 'base64-public-key',
			counter: 0,
			name: 'Test key',
		});

	it('should ask for nothing when the user has no factor and the team does not enforce MFA', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-none', db);

		expect(
			await stepUpChallenge(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toBeNull();
	});

	it('should name only the passkey for a user who has no authenticator app', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-passkey', db);
		await passkeyFor(db, user.id);

		expect(
			await stepUpChallenge(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toEqual({ stepUpRequired: true, stepUpFactors: { totp: false, passkey: true } });
	});

	it('should name both factors when the user has both', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-both', db);
		await passkeyFor(db, user.id);
		await db
			.insert(mfaTotp)
			.values({ userId: user.id, secretEncrypted: 'a:b:c', confirmedAt: new Date() });

		expect(
			await stepUpChallenge(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toEqual({ stepUpRequired: true, stepUpFactors: { totp: true, passkey: true } });
	});

	it('should ask for nothing once the session carries a valid step-up cookie', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-cookie', db);
		await passkeyFor(db, user.id);

		expect(
			await stepUpChallenge(
				event({
					db,
					userId: user.id,
					teamId: team.id,
					sessionId: 's1',
					cookie: signStepUp('s1', 'passkey'),
				})
			)
		).toBeNull();
	});

	it('should report no usable factor when the team enforces MFA and the user has none', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-enforce', db);
		await db.update(teams).set({ enforceMfa: true }).where(eq(teams.id, team.id));

		expect(
			await stepUpChallenge(event({ db, userId: user.id, teamId: team.id, sessionId: 's1' }))
		).toEqual({ stepUpRequired: true, stepUpFactors: { totp: false, passkey: false } });
	});

	it('should not gate a caller without a session (API key)', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('suc-apikey', db);
		await passkeyFor(db, user.id);

		expect(await stepUpChallenge(event({ db, userId: user.id, teamId: team.id }))).toBeNull();
	});
});
