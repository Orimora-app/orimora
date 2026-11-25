/**
 * Recovery of a lost second factor
 * (audit/2026-11-22-mfa-recovery-erstkonto-design.md, A1 and A2): the rules of
 * the admin reset, the trace of a reset from the server shell, and the trace
 * of a backup code used to sign in.
 */
import { describe, expect, it } from 'vitest';
import * as OTPAuth from 'otpauth';
import { and, eq, sql } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import {
	auditEvents,
	mfaBackupCodes,
	mfaTotp,
	teams,
	users,
	webauthnCredentials,
} from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import {
	confirmEnrollment,
	countUnusedBackupCodes,
	isMfaEnabled,
	startEnrollment,
	verifyForLogin,
} from './mfa';
import {
	MfaResetDeniedError,
	applyPendingOperatorMfaReset,
	recordBackupCodeUse,
	recordOperatorMfaReset,
	resetMemberMfa,
} from './mfa-recovery';

type Db = ReturnType<ReturnType<typeof useTestTransaction>['getDb']>;

let counter = 0;
const unique = (label: string) => `${label}-${Date.now()}-${++counter}`;

/** Enrols TOTP for a user and returns the backup codes. */
async function enrolTotp(db: Db, user: { id: string; email: string }): Promise<string[]> {
	await startEnrollment(db, user.id, user.email);
	const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id)).limit(1);
	const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
	const code = new OTPAuth.TOTP({
		issuer: 'Orimora',
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret),
	}).generate();
	return (await confirmEnrollment(db, user.id, code)).backupCodes;
}

async function addPasskey(db: Db, userId: string): Promise<void> {
	await db
		.insert(webauthnCredentials)
		.values({ userId, credentialId: unique('cred'), publicKey: 'pk' });
}

async function addMember(db: Db, teamId: string, label: string) {
	const [member] = await db
		.insert(users)
		.values({ email: `${unique(label)}@example.com`, name: label, teamId })
		.returning();
	return member!;
}

/** A team with an owner, a second admin and a member who has TOTP. */
async function seedTeam(db: Db) {
	const { team, user: owner } = await seedTestTeam(unique('mfa-recovery'), db);
	await db.update(teams).set({ ownerUserId: owner.id }).where(eq(teams.id, team.id));
	const admin = await addMember(db, team.id, 'admin');
	const member = await addMember(db, team.id, 'member');
	await enrolTotp(db, member);
	return { team, owner, admin, member };
}

async function auditOf(db: Db, teamId: string, action: string) {
	return db
		.select()
		.from(auditEvents)
		.where(and(eq(auditEvents.teamId, teamId), eq(auditEvents.action, action)));
}

async function preferencesOf(db: Db, userId: string): Promise<Record<string, unknown>> {
	const [row] = await db
		.select({ preferences: users.preferences })
		.from(users)
		.where(eq(users.id, userId));
	return (row?.preferences ?? {}) as Record<string, unknown>;
}

describe('resetMemberMfa (admin reset, A1)', () => {
	const { getDb } = useTestTransaction();

	it('refuses an admin who has no second factor of their own', async () => {
		const db = getDb();
		const { team, admin, member } = await seedTeam(db);

		const err = await resetMemberMfa(db, {
			actorId: admin.id,
			teamId: team.id,
			targetUserId: member.id,
		}).catch((e: unknown) => e);

		expect(err).toBeInstanceOf(MfaResetDeniedError);
		expect((err as MfaResetDeniedError).reason).toBe('actor_factor_required');
		expect(await isMfaEnabled(db, member.id)).toBe(true);
		expect(await auditOf(db, team.id, 'mfa.admin_reset')).toEqual([]);
	});

	it('accepts a passkey as the admin’s own factor', async () => {
		const db = getDb();
		const { team, admin, member } = await seedTeam(db);
		await addPasskey(db, admin.id);

		const result = await resetMemberMfa(db, {
			actorId: admin.id,
			teamId: team.id,
			targetUserId: member.id,
			ipAddress: '10.0.0.7',
		});

		expect(result).toMatchObject({ userId: member.id, email: member.email });
		expect(await isMfaEnabled(db, member.id)).toBe(false);
		expect(await countUnusedBackupCodes(db, member.id)).toBe(0);
	});

	it('protects the team owner from a reset by another admin', async () => {
		const db = getDb();
		const { team, owner, admin } = await seedTeam(db);
		await enrolTotp(db, owner);
		await enrolTotp(db, admin);

		const err = await resetMemberMfa(db, {
			actorId: admin.id,
			teamId: team.id,
			targetUserId: owner.id,
		}).catch((e: unknown) => e);

		expect(err).toBeInstanceOf(MfaResetDeniedError);
		expect((err as MfaResetDeniedError).reason).toBe('owner_protected');
		expect(await isMfaEnabled(db, owner.id)).toBe(true);
		expect(await countUnusedBackupCodes(db, owner.id)).toBe(10);
	});

	it('refuses a member of another team', async () => {
		const db = getDb();
		const { team, admin } = await seedTeam(db);
		await enrolTotp(db, admin);
		const other = await seedTeam(db);

		const err = await resetMemberMfa(db, {
			actorId: admin.id,
			teamId: team.id,
			targetUserId: other.member.id,
		}).catch((e: unknown) => e);

		expect((err as MfaResetDeniedError).reason).toBe('not_found');
		expect(await isMfaEnabled(db, other.member.id)).toBe(true);
	});

	it('removes TOTP and backup codes, keeps passkeys, audits and tells the member', async () => {
		const db = getDb();
		const { team, admin, member } = await seedTeam(db);
		await enrolTotp(db, admin);
		await addPasskey(db, member.id);

		await resetMemberMfa(db, {
			actorId: admin.id,
			teamId: team.id,
			targetUserId: member.id,
			ipAddress: '10.0.0.8',
		});

		expect(await db.select().from(mfaTotp).where(eq(mfaTotp.userId, member.id))).toEqual([]);
		expect(
			await db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, member.id))
		).toEqual([]);
		expect(
			await db
				.select()
				.from(webauthnCredentials)
				.where(eq(webauthnCredentials.userId, member.id))
		).toHaveLength(1);
		const entries = await auditOf(db, team.id, 'mfa.admin_reset');
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: admin.id,
			resourceId: member.id,
			severity: 'warning',
			ipAddress: '10.0.0.8',
		});
		expect(await preferencesOf(db, member.id)).toMatchObject({ mfaAdminResetNotice: true });
	});
});

describe('recordOperatorMfaReset (trace of scripts/reset-mfa.mjs, A2)', () => {
	const { getDb } = useTestTransaction();

	it('does nothing for an account without the mark', async () => {
		const db = getDb();
		const { team, member } = await seedTeam(db);

		await recordOperatorMfaReset(db, { userId: member.id });

		expect(await auditOf(db, team.id, 'mfa.operator_reset')).toEqual([]);
		expect(await preferencesOf(db, member.id)).not.toHaveProperty('mfaOperatorResetNotice');
	});

	it('writes the audit entry, raises the notice and clears the mark, once', async () => {
		const db = getDb();
		const { team, member } = await seedTeam(db);
		// Set as the script does, with the microseconds Postgres keeps: a claim
		// that compared against the millisecond value read into JS would miss.
		await db.execute(
			sql`update users set mfa_operator_reset_at = '2026-11-22T08:00:00.123456Z' where id = ${member.id}`
		);
		const resetAt = new Date('2026-11-22T08:00:00.123Z');

		await recordOperatorMfaReset(db, { userId: member.id, ipAddress: '10.0.0.9' });
		await recordOperatorMfaReset(db, { userId: member.id, ipAddress: '10.0.0.9' });

		const entries = await auditOf(db, team.id, 'mfa.operator_reset');
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: member.id,
			resourceType: 'user',
			resourceId: member.id,
			severity: 'warning',
			ipAddress: '10.0.0.9',
			metadata: { resetAt: resetAt.toISOString() },
		});
		expect(await preferencesOf(db, member.id)).toMatchObject({ mfaOperatorResetNotice: true });
		const [row] = await db
			.select({ mark: users.mfaOperatorResetAt })
			.from(users)
			.where(eq(users.id, member.id));
		expect(row?.mark).toBeNull();
	});

	it('shows the notice on the request that recorded it', async () => {
		const db = getDb();
		const { member } = await seedTeam(db);
		await db
			.update(users)
			.set({ mfaOperatorResetAt: new Date() })
			.where(eq(users.id, member.id));
		const sessionUser = { id: member.id, preferences: { tourSeen: true } as unknown };

		await applyPendingOperatorMfaReset(db, sessionUser, '10.0.0.9');

		expect(sessionUser.preferences).toEqual({ tourSeen: true, mfaOperatorResetNotice: true });
	});

	it('never fails the sign-in, also for an unknown id', async () => {
		await expect(
			recordOperatorMfaReset(getDb(), { userId: '00000000-0000-4000-8000-000000000000' })
		).resolves.toBe(false);
	});
});

describe('recordBackupCodeUse (A1)', () => {
	const { getDb } = useTestTransaction();

	it('audits a sign-in with a backup code, without raising the low notice yet', async () => {
		const db = getDb();
		const { team, admin } = await seedTeam(db);
		const codes = await enrolTotp(db, admin);
		expect(await verifyForLogin(db, admin.id, codes[0]!)).toBe('backup');

		await recordBackupCodeUse(db, {
			userId: admin.id,
			context: 'login',
			ipAddress: '10.0.0.5',
		});

		const entries = await auditOf(db, team.id, 'mfa.backup_code_used');
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: admin.id,
			resourceId: admin.id,
			severity: 'warning',
			ipAddress: '10.0.0.5',
			metadata: { context: 'login', remaining: 9 },
		});
		expect(JSON.stringify(entries[0])).not.toContain(codes[0]!);
		expect(await preferencesOf(db, admin.id)).not.toHaveProperty('backupCodesLowNotice');
	});

	it('raises the notice once two or fewer codes are left', async () => {
		const db = getDb();
		const { admin } = await seedTeam(db);
		const codes = await enrolTotp(db, admin);
		for (const code of codes.slice(0, 8)) await verifyForLogin(db, admin.id, code);

		await recordBackupCodeUse(db, { userId: admin.id, context: 'login' });

		expect(await countUnusedBackupCodes(db, admin.id)).toBe(2);
		expect(await preferencesOf(db, admin.id)).toMatchObject({ backupCodesLowNotice: true });
	});
});
