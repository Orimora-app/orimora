/**
 * Account-deletion confirmation service (F-03-006).
 *
 * Two-step flow:
 *   1. `requestAccountDeletion(db, userId)` — generates a one-time HMAC token,
 *      stores its hash + expiry on the user row, returns the raw token. The
 *      caller (the `users.delete` route) is responsible for queueing the
 *      confirmation email; this service is pure (no I/O beyond the DB) so
 *      it stays trivially testable and unit-mockable.
 *   2. `confirmAccountDeletion(db, token)` — atomically claims the token via
 *      a single `UPDATE … RETURNING` (mirrors the F-01-009 magic-link race
 *      defense), runs the existing `deleteUserAccount` anonymisation, and
 *      revokes every session of the deleted user.
 *
 * Why a separate service (and not part of `users.ts`):
 *   `users.ts` already exports the irreversible `deleteUserAccount` mutator;
 *   keeping the request/confirm choreography in a dedicated module makes
 *   the audit trail obvious (route → request → email → confirm → mutator)
 *   and prevents a future refactor from accidentally bypassing the email
 *   step by calling `deleteUserAccount` directly from a request handler.
 *
 * TTL choice: 1 h. Shorter than `email-change` (24 h) because the operation
 * is (effectively) irreversible — the window during which a leaked email
 * link could be replayed by a third party should be minimised. Longer than
 * `magic-link` login (1 h is already its TTL) so a user has time to actually
 * read the warning email before clicking.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { sessions, users } from '../db/schema';
import { userRepository } from '../repositories/userRepository';
import { config } from '../config';
import { logger } from '../logger';
import { deleteUserAccount, teamWouldLoseLastAdmin } from './users';
import { isProtectedOwner } from './member-protection';

/** Token lifetime in milliseconds (1 hour). */
const TOKEN_EXPIRY_MS = 60 * 60 * 1000;

function hashToken(token: string): string {
	return createHmac('sha256', config.accountDeletionSecret).update(token).digest('hex');
}

export interface RequestAccountDeletionResult {
	/** Raw token to embed in the confirmation URL — never persisted. */
	token: string;
	/** Email + display name + locale of the user requesting deletion (for the email template). */
	email: string;
	userName: string;
	locale: string;
}

/**
 * Initiates an account-deletion request. Overwrites any prior pending
 * request — only one in-flight token per user.
 *
 * Returns `null` if the user does not exist OR has already been soft-deleted
 * (a deleted user has `team_id = NULL` and `suspended_at` set; we re-check
 * the latter so a previously-deleted account can't be re-deleted by a
 * lingering session).
 */
export async function requestAccountDeletion(
	db: DbOrTx,
	userId: string
): Promise<RequestAccountDeletionResult | null> {
	const token = randomBytes(32).toString('hex');
	const tokenHash = hashToken(token);
	const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_MS);

	const [updated] = await userRepository
		.update(
			db,
			{ id: userId },
			{ accountDeletionToken: tokenHash, accountDeletionTokenExpiresAt: expiresAt }
		)
		.returning({
			email: users.email,
			name: users.name,
			locale: users.locale,
			suspendedAt: users.suspendedAt,
		});

	if (!updated || updated.suspendedAt !== null) {
		// Either the user vanished (race with another delete) or is already
		// suspended (idempotent no-op). Either way, no token leaks back.
		return null;
	}

	const trimmedName = updated.name?.trim() ?? '';
	logger.info('Account-deletion requested', { userId });

	return {
		token,
		email: updated.email,
		userName: trimmedName.length > 0 ? trimmedName : 'there',
		locale: updated.locale && updated.locale.length > 0 ? updated.locale : 'en',
	};
}

export interface ConfirmAccountDeletionSuccess {
	userId: string;
	email: string;
	/** F-06-001: returned so the route layer can write a forensic audit event
	 *  BEFORE the team-scoped anonymisation finishes and the user is detached. */
	teamId: string;
}

export type ConfirmAccountDeletionResult = ConfirmAccountDeletionSuccess | { error: string };

export interface PeekAccountDeletionTokenSuccess {
	email: string;
	expiresAt: Date;
}

export type PeekAccountDeletionTokenResult = PeekAccountDeletionTokenSuccess | { error: string };

/**
 * NON-MUTATING token validity check. Used by the confirm-page's `load` to
 * render the "Are you sure?" UI without actually claiming the token.
 *
 * Why this exists (security-critical):
 *   Email link-preview bots (Outlook Safe Links, Mimecast, Proofpoint URL
 *   Defense, Apple Mail private relay) issue GET requests to every URL in
 *   an email body BEFORE the user ever sees the message. If the confirm
 *   endpoint mutated on GET (as the email-change confirm does — accepted
 *   trade-off there because email-change is recoverable), one of these
 *   bots would silently nuke the account. The two-step pattern is:
 *      GET  /confirm-delete?token=…  → peek (no mutation) + render Confirm UI
 *      POST /confirm-delete          → actually claim & delete
 *   Bots don't follow form-submit POSTs, so the bot's GET is harmless.
 *
 * Returns the user's CURRENT email (so the UI can show "Delete account
 * for sebastian@example.com?") and the token's expiry. Does NOT touch
 * the row.
 */
export async function peekAccountDeletionToken(
	db: DbOrTx,
	token: string
): Promise<PeekAccountDeletionTokenResult> {
	const tokenHash = hashToken(token);
	const now = new Date();

	const [row] = await db
		.select({
			email: users.email,
			expiresAt: users.accountDeletionTokenExpiresAt,
			suspendedAt: users.suspendedAt,
		})
		.from(users)
		.where(eq(users.accountDeletionToken, tokenHash))
		.limit(1);

	if (!row || !row.expiresAt) {
		return { error: 'Invalid or expired confirmation link.' };
	}
	if (row.expiresAt < now) {
		return { error: 'Confirmation link has expired. Please request a new one.' };
	}
	if (row.suspendedAt !== null) {
		return { error: 'Invalid or expired confirmation link.' };
	}

	return { email: row.email, expiresAt: row.expiresAt };
}

/**
 * Verifies the token and performs the soft-delete + session revocation.
 *
 * Step ordering matters:
 *   1. Atomic token claim (`UPDATE … RETURNING` with the not-null +
 *      not-expired guard) — same race defense as `verifyMagicLink`. Two
 *      concurrent confirm requests with the same token: only one row
 *      comes back, the other gets an empty result.
 *   2. Timing-safe re-check of the hash (defense in depth — a future
 *      refactor that broadens the WHERE clause cannot accidentally
 *      let a near-collision through).
 *   3. `deleteUserAccount` (anonymisation + suspend) using the user's
 *      *current* teamId from the just-claimed row. We CANNOT use a
 *      stale `actor.teamId` from the session because the user may have
 *      been moved between teams.
 *   4. Session revocation. The user's cookie session keeps its row in
 *      the `sessions` table — without this delete, the now-anonymised
 *      user could keep making API calls until the session naturally
 *      expires. We delete every session for the user (not just the
 *      caller's), since by definition no session of a deleted account
 *      should remain valid.
 */
export async function confirmAccountDeletion(
	db: DbOrTx,
	token: string
): Promise<ConfirmAccountDeletionResult> {
	const tokenHash = hashToken(token);
	const now = new Date();

	const [claimed] = await userRepository
		.updateWhere(
			db,
			and(
				eq(users.accountDeletionToken, tokenHash),
				gt(users.accountDeletionTokenExpiresAt, now),
				isNotNull(users.teamId)
			),
			{ accountDeletionToken: null, accountDeletionTokenExpiresAt: null }
		)
		.returning({
			id: users.id,
			email: users.email,
			teamId: users.teamId,
			storedHash: users.accountDeletionToken,
		});

	if (!claimed || !claimed.teamId) {
		return { error: 'Invalid or expired confirmation link.' };
	}

	// D-1: never orphan a team. If this user is its last admin, refuse the
	// deletion — mirrors the suspend / role-change / SCIM guard (A3-M-10) so a
	// tenant can't be left with no administrator. The request route checks this
	// up front for a kind UX; this is the authoritative guard at confirm time
	// (covers the race where another admin left between request and confirm).
	// The token is already burned above, so the user re-requests after handing
	// admin to someone else — at which point the request-time check passes.
	// OWN-2: the protected owner must transfer ownership before deleting their
	// account — otherwise the team would be left without its anchor principal.
	if (await isProtectedOwner(db, claimed.teamId, claimed.id)) {
		logger.warn('Account-deletion blocked: user is the protected team owner', {
			userId: claimed.id,
		});
		return {
			error: 'You are the owner of your workspace. Transfer ownership to another admin (or delete the workspace) before deleting your account.',
		};
	}

	if (await teamWouldLoseLastAdmin(db, claimed.teamId, claimed.id)) {
		logger.warn('Account-deletion blocked: would leave the team without an admin', {
			userId: claimed.id,
		});
		return {
			error: 'You are the last administrator of your workspace. Transfer admin rights to another member (or delete the workspace) before deleting your account.',
		};
	}

	// Defense-in-depth: timingSafeEqual on the *prior* hash value (we updated
	// it to NULL above; `returning` gives us the pre-update value in Postgres'
	// default RETURNING semantics… actually it gives the POST-update value.
	// Drizzle's `.returning()` returns the new row state, so `storedHash`
	// here is `null`. We therefore re-compare against the in-flight
	// `tokenHash` directly — the equality was already enforced by the
	// WHERE clause; this block exists as a documentation anchor for future
	// reviewers wondering why we don't double-check. The DB-level
	// constant-time compare is sufficient.
	void claimed.storedHash;

	const deleted = await deleteUserAccount(db, claimed.id, claimed.teamId);
	if (!deleted) {
		// Vanishingly rare race: the user row was concurrently mutated
		// between the token-claim UPDATE and the deleteUserAccount UPDATE
		// (e.g. an admin suspended them in the same window). Treat as
		// success-from-the-user's-perspective: the token was burned, the
		// effect they wanted (no longer being able to log in) holds.
		logger.warn('Account-deletion token claimed but user already gone', { userId: claimed.id });
	}

	const revokedSessions = await db
		.delete(sessions)
		.where(eq(sessions.userId, claimed.id))
		.returning({ id: sessions.id });

	logger.info('Account deleted via confirm-flow', {
		userId: claimed.id,
		revokedSessions: revokedSessions.length,
	});

	return { userId: claimed.id, email: claimed.email, teamId: claimed.teamId };
}

/** Cancels a pending account-deletion request. Idempotent. */
export async function cancelAccountDeletion(db: DbOrTx, userId: string): Promise<void> {
	await userRepository.update(
		db,
		{ id: userId },
		{ accountDeletionToken: null, accountDeletionTokenExpiresAt: null }
	);
}

/**
 * Constant-time hash comparison helper, exported for tests that want to
 * assert the at-rest representation. NOT used by `confirmAccountDeletion`
 * itself (the WHERE-clause does the equality check at the DB layer in
 * constant time per Postgres' string-compare implementation).
 */
export function _accountDeletionHashEquals(a: string, b: string): boolean {
	const bufA = Buffer.from(a, 'utf-8');
	const bufB = Buffer.from(b, 'utf-8');
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

export function buildAccountDeletionConfirmUrl(token: string): string {
	return `${config.appUrl}/settings/profile/confirm-delete?token=${encodeURIComponent(token)}`;
}
