/**
 * Recovery of a lost second factor
 * (design: audit/2026-11-22-mfa-recovery-erstkonto-design.md).
 *
 * Three steps, each leaving a trace the affected account can see:
 *
 *  1. Backup codes, used by the account itself ({@link recordBackupCodeUse}).
 *  2. Reset by an admin of the team ({@link resetMemberMfa}).
 *  3. Reset from the server shell with `scripts/reset-mfa.mjs`, the only way
 *     for the team owner and for a team with a single admin. The script works
 *     on the database alone; the app writes the trace at the next sign-in
 *     ({@link recordOperatorMfaReset}).
 *
 * A reset removes TOTP and backup codes. Passkeys stay: they are a factor of
 * their own and often the way back in.
 */
import { and, eq, isNotNull } from 'drizzle-orm';
import { users } from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { AuthzError } from '#lib/server/errors.ts';
import { logger } from '#lib/server/logger.ts';
import { hasStepUpFactor } from '#lib/server/auth/step-up.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { auditBestEffort, logAuditEvent } from './audit';
import { isProtectedOwner } from './member-protection';
import { adminResetMfa, countUnusedBackupCodes, isMfaEnabled } from './mfa';
import { mergeUserPreferences } from './users';

/** At this many unused backup codes or fewer, the account is told to create new ones. */
export const LOW_BACKUP_CODE_THRESHOLD = 2;

export type MfaResetDenial = 'not_found' | 'actor_factor_required' | 'owner_protected';

const DENIAL_MESSAGES: Record<MfaResetDenial, string> = {
	not_found: 'User not found',
	actor_factor_required:
		'Set up a second factor for your own account (authenticator app or passkey) before resetting someone else’s.',
	owner_protected:
		'The second factor of the team owner cannot be reset by another admin. The owner uses the reset from the server.',
};

/** The admin reset was refused; `reason` is stable for the route and the UI. */
export class MfaResetDeniedError extends AuthzError {
	constructor(readonly reason: MfaResetDenial) {
		super(DENIAL_MESSAGES[reason]);
	}
}

export interface ResetMemberMfaInput {
	/** The admin performing the reset. The caller has checked capability and step-up. */
	actorId: string;
	teamId: string;
	targetUserId: string;
	ipAddress?: string;
}

export interface ResetMemberMfaResult {
	userId: string;
	email: string;
	name: string;
	locale: string;
}

/**
 * Removes a team member's TOTP and backup codes on behalf of an admin.
 *
 * Rules beyond the capability and step-up the route enforces:
 *  - the admin has a second factor of their own (TOTP or passkey), also when
 *    the team does not enforce MFA: a stolen session alone must not be enough
 *    to strip someone's factor (threat T2);
 *  - the team owner is not reset by another admin (threat T1);
 *  - only members of the admin's own team.
 *
 * Audited (`mfa.admin_reset`) in the same transaction as the reset, and the
 * member gets a notice in the app. Returns what the caller needs to mail them.
 *
 * @throws {MfaResetDeniedError}
 */
export async function resetMemberMfa(
	db: DbOrTx,
	input: ResetMemberMfaInput
): Promise<ResetMemberMfaResult> {
	const { actorId, teamId, targetUserId } = input;

	const [target] = await db
		.select({ id: users.id, email: users.email, name: users.name, locale: users.locale })
		.from(users)
		.where(and(eq(users.id, targetUserId), eq(users.teamId, teamId)))
		.limit(1);
	if (!target) throw new MfaResetDeniedError('not_found');
	if (!(await hasStepUpFactor(db, actorId))) {
		throw new MfaResetDeniedError('actor_factor_required');
	}
	if (target.id !== actorId && (await isProtectedOwner(db, teamId, target.id))) {
		throw new MfaResetDeniedError('owner_protected');
	}

	await db.transaction(async (tx) => {
		await adminResetMfa(tx, target.id);
		await logAuditEvent(tx, {
			teamId,
			actorId,
			action: 'mfa.admin_reset',
			resourceType: 'user',
			resourceId: target.id,
			severity: 'warning',
			ipAddress: input.ipAddress,
		});
	});

	await raiseNotice(db, target.id, teamId, { mfaAdminResetNotice: true });
	return { userId: target.id, email: target.email, name: target.name, locale: target.locale };
}

/**
 * When `scripts/reset-mfa.mjs` marked the account, writes the audit entry
 * `mfa.operator_reset`, raises the notice and clears the mark. Returns true
 * when the notice was raised. Never the reason a request fails.
 *
 * Called from the session hook, so it runs on the first request after the
 * reset: at the next sign-in, or at once for a session that is still open.
 */
export async function recordOperatorMfaReset(
	db: DbOrTx,
	input: { userId: string; ipAddress?: string }
): Promise<boolean> {
	try {
		const [user] = await db
			.select({ teamId: users.teamId, resetAt: users.mfaOperatorResetAt })
			.from(users)
			.where(eq(users.id, input.userId))
			.limit(1);
		if (!user?.resetAt) return false;

		// Claim the mark first, so two requests at once leave one entry. The
		// claim matches on "still set", not on the value read above: Postgres
		// keeps microseconds, a JS Date only milliseconds.
		const claimed = await userRepository
			.updateWhere(db, and(eq(users.id, input.userId), isNotNull(users.mfaOperatorResetAt)), {
				mfaOperatorResetAt: null,
			})
			.returning({ id: users.id });
		if (claimed.length === 0) return false;

		// An account without a team (first account before onboarding) has no
		// audit log to write to; the mark is cleared all the same.
		if (!user.teamId) return false;
		await auditBestEffort(db, {
			teamId: user.teamId,
			actorId: input.userId,
			action: 'mfa.operator_reset',
			resourceType: 'user',
			resourceId: input.userId,
			severity: 'warning',
			ipAddress: input.ipAddress,
			metadata: { resetAt: user.resetAt.toISOString() },
		});
		await raiseNotice(db, input.userId, user.teamId, { mfaOperatorResetNotice: true });
		return true;
	} catch (err) {
		logger.warn('Could not record an operator reset of a second factor', {
			error: err,
			userId: input.userId,
		});
		return false;
	}
}

/**
 * Session-hook entry point for {@link recordOperatorMfaReset}. Also sets the
 * notice on the in-memory session user, whose preferences were read before
 * the notice was stored, so the page of this very request already shows it.
 */
export async function applyPendingOperatorMfaReset(
	db: DbOrTx,
	sessionUser: { id: string; preferences: unknown },
	ipAddress?: string
): Promise<void> {
	if (!(await recordOperatorMfaReset(db, { userId: sessionUser.id, ipAddress }))) return;
	const current =
		sessionUser.preferences && typeof sessionUser.preferences === 'object'
			? (sessionUser.preferences as Record<string, unknown>)
			: {};
	sessionUser.preferences = { ...current, mfaOperatorResetNotice: true };
}

/**
 * Trace of a backup code that was just spent: an audit entry
 * (`mfa.backup_code_used`) and, when few are left, a notice for the account.
 * Best effort; the code itself is never recorded.
 */
export async function recordBackupCodeUse(
	db: DbOrTx,
	input: { userId: string; context: 'login' | 'step_up'; ipAddress?: string }
): Promise<void> {
	try {
		const [user] = await db
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, input.userId))
			.limit(1);
		if (!user?.teamId) return;

		const remaining = await countUnusedBackupCodes(db, input.userId);
		await auditBestEffort(db, {
			teamId: user.teamId,
			actorId: input.userId,
			action: 'mfa.backup_code_used',
			resourceType: 'user',
			resourceId: input.userId,
			severity: 'warning',
			ipAddress: input.ipAddress,
			metadata: { context: input.context, remaining },
		});
		if (remaining <= LOW_BACKUP_CODE_THRESHOLD) {
			await mergeUserPreferences(db, input.userId, user.teamId, {
				backupCodesLowNotice: true,
			});
		}
	} catch (err) {
		logger.warn('Could not record the use of a backup code', {
			error: err,
			userId: input.userId,
		});
	}
}

/**
 * For the "backup codes are running out" notice: the number of unused codes
 * when the account has TOTP and is at or below the threshold, else `null`.
 */
export async function getLowBackupCodeCount(db: DbOrTx, userId: string): Promise<number | null> {
	if (!(await isMfaEnabled(db, userId))) return null;
	const remaining = await countUnusedBackupCodes(db, userId);
	return remaining <= LOW_BACKUP_CODE_THRESHOLD ? remaining : null;
}

/** A notice is a courtesy on top of the audit entry; failing to set it must not undo the action. */
async function raiseNotice(
	db: DbOrTx,
	userId: string,
	teamId: string,
	patch: Record<string, boolean>
): Promise<void> {
	try {
		await mergeUserPreferences(db, userId, teamId, patch);
	} catch (err) {
		logger.warn('Could not raise an account notice', { error: err, userId });
	}
}
