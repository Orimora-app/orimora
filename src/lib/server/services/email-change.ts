import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, isNotNull, or } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { users, teams } from '../db/schema';
import { config } from '../config';
import { logger } from '../logger';
import { pseudonymiseEmailForLogs } from '../auth/log-pii';
import { normalizeEmail } from '../utils/normalize-email';
import { userRepository } from '../repositories/userRepository';
import { emailDomainAllowed } from '#lib/server/utils/email-domains.ts';

const TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

function hashToken(token: string): string {
	return createHmac('sha256', config.emailChangeSecret).update(token).digest('hex');
}

/** Constant-time compare of two hex hashes. */
function tokenMatches(storedHash: string | null, providedHash: string): boolean {
	if (!storedHash) return false;
	const a = Buffer.from(storedHash, 'utf-8');
	const b = Buffer.from(providedHash, 'utf-8');
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/** Clears every email-change field on a user row (cancel / expiry / apply cleanup). */
async function clearEmailChange(db: DbOrTx, userId: string): Promise<void> {
	await userRepository.update(
		db,
		{ id: userId },
		{
			pendingEmail: null,
			emailChangeOldToken: null,
			emailChangeNewToken: null,
			emailChangeOldConfirmedAt: null,
			emailChangeNewConfirmedAt: null,
			emailChangeTokenExpiresAt: null,
		}
	);
}

/**
 * EC-1: initiates a dual-confirmation email change.
 *
 * Mints TWO single-use tokens: one for the OLD address (authorises the change +
 * early-warns the legitimate owner) and one for the NEW address (proves the user
 * controls the destination mailbox). Both are hashed at rest; the raw tokens are
 * returned to the caller to embed in the two confirmation emails and never stored.
 * The change applies only once BOTH have been confirmed (see {@link confirmEmailChange}).
 */
export async function requestEmailChange(
	db: DbOrTx,
	userId: string,
	newEmail: string
): Promise<{ oldToken: string; newToken: string } | { error: string }> {
	const normalised = normalizeEmail(newEmail);

	const [existing] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, normalised))
		.limit(1);

	if (existing) return { error: 'This email address is already in use.' };

	// A3-L-9: re-check the team's allowed-domain policy. An unchecked change can
	// move the account to a domain the team's SSO no longer recognises — orphaning
	// future SSO logins keyed on the old email (which then fork a fresh account).
	const [team] = await db
		.select({ allowedDomains: teams.allowedDomains })
		.from(users)
		.innerJoin(teams, eq(users.teamId, teams.id))
		.where(eq(users.id, userId))
		.limit(1);
	const allowed = team?.allowedDomains
		? team.allowedDomains
				.split(',')
				.map((d) => d.trim().toLowerCase())
				.filter(Boolean)
		: null;
	if (!emailDomainAllowed(normalised, allowed)) {
		return { error: "This email address is not in your team's allowed domains." };
	}

	const oldToken = randomBytes(32).toString('hex');
	const newToken = randomBytes(32).toString('hex');
	const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_MS);

	await userRepository.update(
		db,
		{ id: userId },
		{
			pendingEmail: normalised,
			emailChangeOldToken: hashToken(oldToken),
			emailChangeOldConfirmedAt: null,
			emailChangeNewToken: hashToken(newToken),
			emailChangeNewConfirmedAt: null,
			emailChangeTokenExpiresAt: expiresAt,
		}
	);

	return { oldToken, newToken };
}

/**
 * Result of a successful email change. Includes the OLD email + the user's
 * display name + locale so the calling route can dispatch a notification
 * to the previous address (closes F-01-003 — Account-Takeover-Vector).
 *
 * The old-email notification is the caller's responsibility because the
 * email infrastructure (queueEmail, renderEmailChangedNotificationEmail)
 * lives in `#lib/server/email` / `#lib/server/queues` and we keep the
 * service layer pure (no I/O beyond the DB).
 */
export interface EmailChangeSuccess {
	newEmail: string;
	previousEmail: string;
	userName: string;
	locale: string;
	/** F-06-001: returned so the route layer can write an audit event. */
	userId: string;
	/** F-06-001: returned so the route layer can write an audit event. */
	teamId: string;
}

export type ConfirmEmailChangeResult =
	/** One side confirmed; still waiting on the other before the change applies. */
	| { ok: true; status: 'awaiting_old' | 'awaiting_new' }
	/**
	 * Both sides confirmed and the change is applied. `success` is present for the
	 * request that actually applied it (so it dispatches exactly one notification);
	 * absent if a concurrent confirmation applied it first.
	 */
	| { ok: true; status: 'completed'; success?: EmailChangeSuccess }
	| { ok: false; error: string };

type EmailChangeRow = {
	id: string;
	email: string;
	name: string;
	locale: string;
	teamId: string;
	pendingEmail: string;
	emailChangeOldToken: string | null;
	emailChangeNewToken: string | null;
};

/**
 * Verifies one email-change token and records that side's confirmation. Once
 * BOTH the old and the new address have confirmed, the new email is applied
 * atomically (A3-L-2 single-use claim) and the previous email is returned so
 * the caller can notify it. A single token only ever confirms its own side.
 */
export async function confirmEmailChange(
	db: DbOrTx,
	token: string
): Promise<ConfirmEmailChangeResult> {
	const tokenHash = hashToken(token);

	const [user] = await db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			locale: users.locale,
			teamId: users.teamId,
			pendingEmail: users.pendingEmail,
			emailChangeOldToken: users.emailChangeOldToken,
			emailChangeNewToken: users.emailChangeNewToken,
			emailChangeOldConfirmedAt: users.emailChangeOldConfirmedAt,
			emailChangeNewConfirmedAt: users.emailChangeNewConfirmedAt,
			emailChangeTokenExpiresAt: users.emailChangeTokenExpiresAt,
		})
		.from(users)
		.where(
			or(eq(users.emailChangeOldToken, tokenHash), eq(users.emailChangeNewToken, tokenHash))
		)
		.limit(1);

	if (!user || !user.pendingEmail || !user.emailChangeTokenExpiresAt || !user.teamId) {
		return { ok: false, error: 'Invalid or expired confirmation link.' };
	}

	const isOld = tokenMatches(user.emailChangeOldToken, tokenHash);
	const isNew = tokenMatches(user.emailChangeNewToken, tokenHash);
	if (!isOld && !isNew) {
		return { ok: false, error: 'Invalid or expired confirmation link.' };
	}

	// Expiry — clear the whole request so a stale link can't linger.
	if (user.emailChangeTokenExpiresAt < new Date()) {
		await clearEmailChange(db, user.id);
		return { ok: false, error: 'Confirmation link has expired. Please request a new one.' };
	}

	const now = new Date();
	let oldConfirmedAt = user.emailChangeOldConfirmedAt;
	let newConfirmedAt = user.emailChangeNewConfirmedAt;

	// Persist this side's confirmation and read back the AUTHORITATIVE state of
	// both sides via RETURNING. Concurrent confirmations serialize on the row
	// lock, so whichever commits second observes both sides set and applies —
	// the read-then-decide race ("both saw the other as still null") can't drop
	// the apply.
	if (isOld && !oldConfirmedAt) {
		const [row] = await userRepository
			.update(db, { id: user.id }, { emailChangeOldConfirmedAt: now })
			.returning({
				oldC: users.emailChangeOldConfirmedAt,
				newC: users.emailChangeNewConfirmedAt,
			});
		oldConfirmedAt = row?.oldC ?? now;
		newConfirmedAt = row?.newC ?? newConfirmedAt;
	} else if (isNew && !newConfirmedAt) {
		const [row] = await userRepository
			.update(db, { id: user.id }, { emailChangeNewConfirmedAt: now })
			.returning({
				oldC: users.emailChangeOldConfirmedAt,
				newC: users.emailChangeNewConfirmedAt,
			});
		newConfirmedAt = row?.newC ?? now;
		oldConfirmedAt = row?.oldC ?? oldConfirmedAt;
	}

	if (!oldConfirmedAt) return { ok: true, status: 'awaiting_old' };
	if (!newConfirmedAt) return { ok: true, status: 'awaiting_new' };

	// `pendingEmail` / `teamId` are control-flow-narrowed to non-null by the guard
	// above; build the explicitly-typed row so the apply helper sees no nulls.
	return applyEmailChange(db, {
		id: user.id,
		email: user.email,
		name: user.name,
		locale: user.locale,
		teamId: user.teamId,
		pendingEmail: user.pendingEmail,
		emailChangeOldToken: user.emailChangeOldToken,
		emailChangeNewToken: user.emailChangeNewToken,
	});
}

async function applyEmailChange(
	db: DbOrTx,
	user: EmailChangeRow
): Promise<ConfirmEmailChangeResult> {
	if (!user.emailChangeOldToken || !user.emailChangeNewToken) {
		return { ok: false, error: 'Invalid or expired confirmation link.' };
	}

	const newEmail = user.pendingEmail;
	const previousEmail = user.email;

	// Conflict: the target address was claimed since the request was made.
	const [conflict] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, newEmail))
		.limit(1);
	if (conflict) {
		await clearEmailChange(db, user.id);
		return { ok: false, error: 'This email address is already in use.' };
	}

	// A3-L-2: atomic single-use claim. The match requires BOTH tokens still
	// present AND both confirmations recorded — a concurrent/replayed apply
	// within the window finds the tokens already cleared (0 rows) and is a no-op.
	const claimed = await userRepository
		.updateWhere(
			db,
			and(
				eq(users.id, user.id),
				eq(users.emailChangeOldToken, user.emailChangeOldToken),
				eq(users.emailChangeNewToken, user.emailChangeNewToken),
				isNotNull(users.emailChangeOldConfirmedAt),
				isNotNull(users.emailChangeNewConfirmedAt)
			),
			{
				email: newEmail,
				pendingEmail: null,
				emailChangeOldToken: null,
				emailChangeNewToken: null,
				emailChangeOldConfirmedAt: null,
				emailChangeNewConfirmedAt: null,
				emailChangeTokenExpiresAt: null,
			}
		)
		.returning({ id: users.id });

	if (claimed.length === 0) {
		// A concurrent confirmation applied it first — done, but THIS request
		// must not send a duplicate previous-address notification.
		return { ok: true, status: 'completed' };
	}

	// F-20-005: pseudonymise email before logging (F-01-016 PII-in-logs policy).
	logger.info('Email address changed', {
		userId: user.id,
		newEmailHash: pseudonymiseEmailForLogs(newEmail),
	});

	const trimmedName = user.name?.trim() ?? '';
	return {
		ok: true,
		status: 'completed',
		success: {
			newEmail,
			previousEmail,
			userName: trimmedName.length > 0 ? trimmedName : 'there',
			locale: user.locale && user.locale.length > 0 ? user.locale : 'en',
			userId: user.id,
			teamId: user.teamId,
		},
	};
}

/** Cancels a pending email change request (authenticated self-service). */
export async function cancelEmailChange(db: DbOrTx, userId: string): Promise<void> {
	await clearEmailChange(db, userId);
}

/**
 * Cancels a pending email change via a token from the OLD-address email
 * ("this wasn't me — reject"). No session required: possession of the
 * old-mailbox token is sufficient to abort. Idempotent.
 */
export async function cancelEmailChangeByToken(
	db: DbOrTx,
	token: string
): Promise<{ ok: boolean }> {
	const tokenHash = hashToken(token);
	const cleared = await userRepository
		.updateWhere(
			db,
			or(eq(users.emailChangeOldToken, tokenHash), eq(users.emailChangeNewToken, tokenHash)),
			{
				pendingEmail: null,
				emailChangeOldToken: null,
				emailChangeNewToken: null,
				emailChangeOldConfirmedAt: null,
				emailChangeNewConfirmedAt: null,
				emailChangeTokenExpiresAt: null,
			}
		)
		.returning({ id: users.id });
	return { ok: cleared.length > 0 };
}

export interface AdminSetEmailResult {
	previousEmail: string;
	newEmail: string;
	userName: string;
	locale: string;
	userId: string;
	teamId: string;
}

/**
 * EC-3 recovery: a system admin sets a user's email directly, bypassing
 * dual-confirmation. This is the escape hatch for an inaccessible old mailbox
 * (which would otherwise permanently block self-service). System-admin only,
 * team-scoped; the route layer additionally enforces step-up + audit.
 */
export async function adminSetUserEmail(
	db: DbOrTx,
	opts: {
		actorIsSystemAdmin: boolean;
		actorTeamId: string;
		targetUserId: string;
		newEmail: string;
	}
): Promise<AdminSetEmailResult | { error: string }> {
	if (!opts.actorIsSystemAdmin) {
		return { error: 'Only a system administrator can set a user’s email.' };
	}
	const normalised = normalizeEmail(opts.newEmail);

	const [existing] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, normalised))
		.limit(1);
	if (existing && existing.id !== opts.targetUserId) {
		return { error: 'This email address is already in use.' };
	}

	const [target] = await db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			locale: users.locale,
			teamId: users.teamId,
		})
		.from(users)
		.where(and(eq(users.id, opts.targetUserId), eq(users.teamId, opts.actorTeamId)))
		.limit(1);
	if (!target || !target.teamId) return { error: 'User not found.' };
	if (normalizeEmail(target.email) === normalised) {
		return { error: 'This is already the user’s email address.' };
	}

	await userRepository.update(
		db,
		{ id: target.id, teamId: opts.actorTeamId },
		{
			email: normalised,
			pendingEmail: null,
			emailChangeOldToken: null,
			emailChangeNewToken: null,
			emailChangeOldConfirmedAt: null,
			emailChangeNewConfirmedAt: null,
			emailChangeTokenExpiresAt: null,
		}
	);

	logger.info('Email address set by system admin (recovery)', {
		actorTeamId: opts.actorTeamId,
		targetUserId: target.id,
		newEmailHash: pseudonymiseEmailForLogs(normalised),
	});

	const trimmedName = target.name?.trim() ?? '';
	return {
		previousEmail: target.email,
		newEmail: normalised,
		userName: trimmedName.length > 0 ? trimmedName : 'there',
		locale: target.locale && target.locale.length > 0 ? target.locale : 'en',
		userId: target.id,
		teamId: target.teamId,
	};
}

export function buildEmailChangeUrl(token: string): string {
	return `${config.appUrl}/settings/profile/confirm-email?token=${encodeURIComponent(token)}`;
}

export function buildEmailRejectUrl(token: string): string {
	return `${config.appUrl}/settings/profile/reject-email-change?token=${encodeURIComponent(token)}`;
}
