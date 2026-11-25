/**
 * scripts/reset-mfa.mjs — reset of a second factor from the server shell.
 *
 * The script is standalone (plain SQL). The integration part enrols a second
 * factor through the app's own services, runs the script's function against
 * the same database, and checks the result through the app again: the factor
 * is gone, the passkey is not, and the app writes the trace. If tables or
 * columns ever drift apart, this fails (threat T8 of the design).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import * as OTPAuth from 'otpauth';
import { and, eq } from 'drizzle-orm';
import { ResetMfaError, resetMfa } from '../../scripts/reset-mfa.mjs';
import { cleanupTeam, getSharedTestDb, seedTestTeam } from './helpers/db';
import { auditEvents, mfaTotp, users, webauthnCredentials } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import {
	confirmEnrollment,
	countUnusedBackupCodes,
	isMfaEnabled,
	startEnrollment,
	verifyForLogin,
} from '#lib/server/services/mfa.ts';
import { recordOperatorMfaReset } from '#lib/server/services/mfa-recovery.ts';
import { validateSession, createSession } from '#lib/server/auth/session.ts';

type Row = Record<string, unknown>;

/** Stand-in for the `postgres` client: answers by the text of the query. */
function fakeSql(state: { user?: Row; totp?: number; codes?: number; passkeys?: number }) {
	const writes: string[] = [];
	const sql = async (strings: TemplateStringsArray): Promise<Row[]> => {
		const text = strings.join('?').replace(/\s+/g, ' ').trim();
		if (text.startsWith('select id, suspended_at from users')) {
			return state.user ? [state.user] : [];
		}
		if (text.startsWith('select count(*)::int as n from webauthn_credentials')) {
			return [{ n: state.passkeys ?? 0 }];
		}
		writes.push(text);
		if (text.startsWith('delete from mfa_backup_codes')) {
			return Array.from({ length: state.codes ?? 0 }, () => ({ id: 'c' }));
		}
		if (text.startsWith('delete from mfa_totp')) {
			return Array.from({ length: state.totp ?? 0 }, () => ({ user_id: 'u1' }));
		}
		if (text.startsWith('update users set mfa_operator_reset_at')) return [];
		throw new Error(`unexpected query: ${text}`);
	};
	sql.begin = async (run: (tx: typeof sql) => Promise<unknown>) => run(sql);
	return { sql: sql as unknown as Parameters<typeof resetMfa>[0], writes };
}

describe('reset-mfa — rules', () => {
	it('removes TOTP and backup codes, marks the account, and leaves passkeys alone', async () => {
		const { sql, writes } = fakeSql({
			user: { id: 'u1', suspended_at: null },
			totp: 1,
			codes: 7,
			passkeys: 2,
		});

		const result = await resetMfa(sql, { email: '  Admin@Example.com ' });

		expect(result).toEqual({
			email: 'admin@example.com',
			hadTotp: true,
			backupCodesRemoved: 7,
			passkeys: 2,
			changed: true,
		});
		expect(writes.map((w) => w.split(' ').slice(0, 3).join(' '))).toEqual([
			'delete from mfa_backup_codes',
			'delete from mfa_totp',
			'update users set',
		]);
		expect(writes.join('\n')).not.toContain('webauthn_credentials');
	});

	it('refuses an unknown address and writes nothing', async () => {
		const { sql, writes } = fakeSql({});

		await expect(resetMfa(sql, { email: 'nobody@example.com' })).rejects.toMatchObject({
			name: 'ResetMfaError',
			code: 'UNKNOWN_EMAIL',
		});
		expect(writes).toEqual([]);
	});

	it('refuses a suspended account and writes nothing', async () => {
		const { sql, writes } = fakeSql({ user: { id: 'u1', suspended_at: new Date() }, totp: 1 });

		await expect(resetMfa(sql, { email: 'gone@example.com' })).rejects.toMatchObject({
			code: 'SUSPENDED',
		});
		expect(writes).toEqual([]);
	});

	it('refuses something that is not an address, before touching the database', async () => {
		const untouched = (() => {
			throw new Error('must not query');
		}) as unknown as Parameters<typeof resetMfa>[0];

		await expect(resetMfa(untouched, { email: 'not-an-address' })).rejects.toBeInstanceOf(
			ResetMfaError
		);
	});

	it('leaves no mark when the account had nothing to reset', async () => {
		const { sql, writes } = fakeSql({ user: { id: 'u1', suspended_at: null }, passkeys: 1 });

		const result = await resetMfa(sql, { email: 'plain@example.com' });

		expect(result).toMatchObject({ hadTotp: false, backupCodesRemoved: 0, changed: false });
		expect(writes.some((w) => w.startsWith('update users'))).toBe(false);
	});
});

describe('reset-mfa — against the app (Integration)', () => {
	const sql = postgres(
		process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase',
		{ max: 1, onnotice: () => {} }
	);
	const db = getSharedTestDb();
	let teamId: string;
	let userId: string;
	let email: string;
	let backupCodes: string[];

	beforeAll(async () => {
		const seeded = await seedTestTeam('reset-mfa-' + Date.now());
		teamId = seeded.team.id;
		userId = seeded.user.id;
		email = seeded.user.email;

		await startEnrollment(db, userId, email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		const code = new OTPAuth.TOTP({
			issuer: 'Orimora',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			secret: OTPAuth.Secret.fromBase32(secret),
		}).generate();
		({ backupCodes } = await confirmEnrollment(db, userId, code));
		await db
			.insert(webauthnCredentials)
			.values({ userId, credentialId: `reset-mfa-${userId}`, publicKey: 'pk' });
	});

	afterAll(async () => {
		await db.delete(auditEvents).where(eq(auditEvents.teamId, teamId));
		await cleanupTeam(teamId);
		await sql.end({ timeout: 5 });
	});

	it('removes the factor the app enrolled, keeps the passkey, and the app sees the mark', async () => {
		expect(await isMfaEnabled(db, userId)).toBe(true);

		const result = await resetMfa(sql, { email: email.toUpperCase() });

		expect(result).toMatchObject({
			email,
			hadTotp: true,
			backupCodesRemoved: 10,
			passkeys: 1,
			changed: true,
		});
		expect(await isMfaEnabled(db, userId)).toBe(false);
		expect(await countUnusedBackupCodes(db, userId)).toBe(0);
		expect(await verifyForLogin(db, userId, backupCodes[0]!)).toBeNull();
		const passkeys = await db
			.select({ id: webauthnCredentials.id })
			.from(webauthnCredentials)
			.where(eq(webauthnCredentials.userId, userId));
		expect(passkeys).toHaveLength(1);

		// The session layer reports the pending trace to the hook.
		const sessionId = await createSession(db, userId);
		const session = await validateSession(db, sessionId);
		expect(session?.operatorMfaResetPending).toBe(true);
	});

	it('lets the app write the audit entry and the notice at the next sign-in', async () => {
		expect(await recordOperatorMfaReset(db, { userId, ipAddress: '10.0.0.3' })).toBe(true);

		const entries = await db
			.select()
			.from(auditEvents)
			.where(
				and(eq(auditEvents.teamId, teamId), eq(auditEvents.action, 'mfa.operator_reset'))
			);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: userId,
			resourceId: userId,
			severity: 'warning',
		});
		const [row] = await db
			.select({ preferences: users.preferences, mark: users.mfaOperatorResetAt })
			.from(users)
			.where(eq(users.id, userId));
		expect(row?.preferences).toMatchObject({ mfaOperatorResetNotice: true });
		expect(row?.mark).toBeNull();
	});

	it('is a no-op the second time and leaves no new mark', async () => {
		const result = await resetMfa(sql, { email });

		expect(result).toMatchObject({ hadTotp: false, backupCodesRemoved: 0, changed: false });
		const [row] = await db
			.select({ mark: users.mfaOperatorResetAt })
			.from(users)
			.where(eq(users.id, userId));
		expect(row?.mark).toBeNull();
	});

	it('refuses a suspended account', async () => {
		await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, userId));

		await expect(resetMfa(sql, { email })).rejects.toMatchObject({ code: 'SUSPENDED' });
	});
});
