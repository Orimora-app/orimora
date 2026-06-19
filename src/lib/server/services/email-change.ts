import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { users, teams } from '../db/schema';
import { config } from '../config';
import { logger } from '../logger';
import { pseudonymiseEmailForLogs } from '../auth/log-pii';
import { normalizeEmail } from '../utils/normalize-email';
import { userRepository } from '../repositories/userRepository';
import { emailDomainAllowed } from './identity-providers';

const TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

function hashToken(token: string): string {
	return createHmac('sha256', config.emailChangeSecret).update(token).digest('hex');
}

/**
 * Initiates an email change request.
 * Stores the new address + hashed token on the user record.
 * Returns the raw token to embed in the confirmation URL (never stored).
 */
export async function requestEmailChange(
	db: DbOrTx,
	userId: string,
	newEmail: string
): Promise<{ token: string } | { error: string }> {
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

	const token = randomBytes(32).toString('hex');
	const tokenHash = hashToken(token);
	const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_MS);

	await userRepository.update(
		db,
		{ id: userId },
		{
			pendingEmail: normalised,
			emailChangeToken: tokenHash,
			emailChangeTokenExpiresAt: expiresAt,
		}
	);

	return { token };
}

/**
 * Result of a successful email change. Includes the OLD email + the user's
 * display name + locale so the calling route can dispatch a notification
 * to the previous address (closes F-01-003 — Account-Takeover-Vector).
 *
 * The old-email notification is the caller's responsibility because the
 * email infrastructure (queueEmail, renderEmailChangedNotificationEmail)
 * lives in `$lib/server/email` / `$lib/server/queues` and we keep the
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

/**
 * Verifies the email change token and applies the new email.
 * Returns the updated user email + previous email on success so the caller
 * can notify the previous address (F-01-003 mitigation).
 */
export async function confirmEmailChange(
	db: DbOrTx,
	token: string
): Promise<EmailChangeSuccess | { error: string }> {
	const tokenHash = hashToken(token);

	const [user] = await db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			locale: users.locale,
			teamId: users.teamId,
			pendingEmail: users.pendingEmail,
			emailChangeToken: users.emailChangeToken,
			emailChangeTokenExpiresAt: users.emailChangeTokenExpiresAt,
		})
		.from(users)
		.where(eq(users.emailChangeToken, tokenHash))
		.limit(1);

	if (
		!user ||
		!user.pendingEmail ||
		!user.emailChangeToken ||
		!user.emailChangeTokenExpiresAt ||
		!user.teamId
	) {
		return { error: 'Invalid or expired confirmation link.' };
	}

	const storedHash = Buffer.from(user.emailChangeToken, 'utf-8');
	const providedHash = Buffer.from(tokenHash, 'utf-8');
	const maxLen = Math.max(storedHash.length, providedHash.length);
	const a = Buffer.concat([storedHash, Buffer.alloc(maxLen - storedHash.length)]);
	const b = Buffer.concat([providedHash, Buffer.alloc(maxLen - providedHash.length)]);
	if (!timingSafeEqual(a, b)) {
		return { error: 'Invalid or expired confirmation link.' };
	}

	if (user.emailChangeTokenExpiresAt < new Date()) {
		await userRepository.update(
			db,
			{ id: user.id },
			{ pendingEmail: null, emailChangeToken: null, emailChangeTokenExpiresAt: null }
		);
		return { error: 'Confirmation link has expired. Please request a new one.' };
	}

	const newEmail = user.pendingEmail;
	const previousEmail = user.email;

	const [conflict] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, newEmail))
		.limit(1);

	if (conflict) {
		await userRepository.update(
			db,
			{ id: user.id },
			{ pendingEmail: null, emailChangeToken: null, emailChangeTokenExpiresAt: null }
		);
		return { error: 'This email address is already in use.' };
	}

	// A3-L-2: atomic single-use claim. The token must still be present on the row
	// for THIS update to match — a concurrent/replayed confirmation within the 24h
	// window finds the token already cleared (0 rows) and is rejected, instead of
	// the prior non-atomic select-then-update which both requests could pass.
	const claimed = await userRepository
		.updateWhere(db, and(eq(users.id, user.id), eq(users.emailChangeToken, tokenHash)), {
			email: newEmail,
			pendingEmail: null,
			emailChangeToken: null,
			emailChangeTokenExpiresAt: null,
		})
		.returning({ id: users.id });

	if (claimed.length === 0) {
		return { error: 'Invalid or expired confirmation link.' };
	}

	// F-20-005: pseudonymise email before logging (consistent with email/index.ts
	// and the F-01-016 PII-in-logs policy).
	logger.info('Email address changed', {
		userId: user.id,
		newEmailHash: pseudonymiseEmailForLogs(newEmail),
	});

	const trimmedName = user.name?.trim() ?? '';
	return {
		newEmail,
		previousEmail,
		userName: trimmedName.length > 0 ? trimmedName : 'there',
		locale: user.locale && user.locale.length > 0 ? user.locale : 'en',
		userId: user.id,
		teamId: user.teamId,
	};
}

/** Cancels a pending email change request. */
export async function cancelEmailChange(db: DbOrTx, userId: string): Promise<void> {
	await userRepository.update(
		db,
		{ id: userId },
		{ pendingEmail: null, emailChangeToken: null, emailChangeTokenExpiresAt: null }
	);
}

export function buildEmailChangeUrl(token: string): string {
	return `${config.appUrl}/settings/profile/confirm-email?token=${encodeURIComponent(token)}`;
}
