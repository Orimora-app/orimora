import { createHmac, timingSafeEqual } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { error, type RequestEvent } from '@sveltejs/kit';
import { config, isProd } from '#lib/server/config.ts';
import { isMfaEnabled } from '#lib/server/services/mfa.ts';
import { usablePasskeyPredicate } from '#lib/server/services/webauthn.ts';
import { webauthnCredentials, teams } from '#lib/server/db/schema/index.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';

/**
 * Step-up authentication (E2.6).
 *
 * Sensitive actions require a recent factor re-verification, recorded in a
 * short-lived HMAC-signed cookie bound to the CURRENT session id. Because the app
 * is single-session-per-user (`createLoginSession` revokes siblings), a cookie
 * tied to `session.id` can't outlive its session or be replayed onto another. No
 * DB column / Redis dependency.
 *
 * Soft gate (confirmed policy): users with NO step-up factor (no TOTP, no passkey)
 * are not gated — avoids locking out magic-link-only admins.
 */
export const STEP_UP_COOKIE = 'step_up';
const TTL_MS = 10 * 60 * 1000;
export type StepUpFactor = 'totp' | 'passkey';

function sign(payload: string): string {
	return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
}

/** Builds the signed step-up cookie value for a session + factor. */
export function signStepUp(sessionId: string, factor: StepUpFactor): string {
	const payload = `${sessionId}.${factor}.${Date.now() + TTL_MS}`;
	return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

/** Returns the factor for a valid, unexpired cookie bound to `sessionId`, else null. */
export function verifyStepUp(value: string | undefined, sessionId: string): StepUpFactor | null {
	if (!value) return null;
	const dot = value.lastIndexOf('.');
	if (dot < 0) return null;
	let payload: string;
	try {
		payload = Buffer.from(value.slice(0, dot), 'base64url').toString();
	} catch {
		return null;
	}
	const expected = sign(payload);
	const a = Buffer.from(value.slice(dot + 1));
	const b = Buffer.from(expected);
	if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
	const [sid, factor, expStr] = payload.split('.');
	if (sid !== sessionId) return null; // bound to this session only
	if (factor !== 'totp' && factor !== 'passkey') return null;
	if (!expStr || Number(expStr) < Date.now()) return null;
	return factor;
}

export function stepUpCookieOptions() {
	return {
		path: '/',
		httpOnly: true,
		secure: isProd,
		sameSite: 'lax' as const,
		maxAge: Math.floor(TTL_MS / 1000),
	};
}

/** Which factors a user can re-verify with. */
export interface StepUpFactors {
	totp: boolean;
	passkey: boolean;
}

export async function getStepUpFactors(db: Db, userId: string): Promise<StepUpFactors> {
	const [totp, [{ count } = { count: 0 }]] = await Promise.all([
		isMfaEnabled(db, userId),
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(webauthnCredentials)
			// A passkey of another hostname cannot satisfy step-up here (PK-H-1).
			.where(and(eq(webauthnCredentials.userId, userId), usablePasskeyPredicate())),
	]);
	return { totp, passkey: count > 0 };
}

/** True when the user has a factor that can satisfy step-up (TOTP or a passkey). */
export async function hasStepUpFactor(db: Db, userId: string): Promise<boolean> {
	const factors = await getStepUpFactors(db, userId);
	return factors.totp || factors.passkey;
}

/** Whether the user's team enforces MFA (hard gate). */
async function teamEnforcesMfa(db: Db, teamId: string | null | undefined): Promise<boolean> {
	if (!teamId) return false;
	const [row] = await db
		.select({ enforceMfa: teams.enforceMfa })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return row?.enforceMfa ?? false;
}

/**
 * A3-M-4: the soft gate (factor-less users pass) is correct ONLY when the team
 * does not enforce MFA. Under enforce-MFA a factor-less caller reaching a
 * step-up-gated action is, in practice, an SSO user (non-SSO factor-less users
 * are already forced to enroll by the HTTP MFA gate) — letting them auto-pass
 * sensitive admin actions (incl. *disabling* enforce-MFA) contradicts threat
 * model T4. So under enforce-MFA, no factor = blocked (must enrol a local
 * factor), never a silent pass.
 *
 * Returns 'pass' (proceed), 'block' (no factor under enforce-MFA → must enrol),
 * or 'verify' (a factor exists → check the step-up cookie).
 */
async function stepUpDisposition(
	db: Db,
	userId: string,
	teamId: string | null | undefined
): Promise<'pass' | 'block' | 'verify'> {
	if (await hasStepUpFactor(db, userId)) return 'verify';
	return (await teamEnforcesMfa(db, teamId)) ? 'block' : 'pass';
}

/**
 * What a form action hands the page when the caller has to re-verify first:
 * the factors this user can use, so the page offers only those. Both `false`
 * means the team enforces MFA and the user has no factor yet: they must set
 * one up, no prompt can satisfy the gate.
 */
export interface StepUpChallenge {
	stepUpRequired: true;
	stepUpFactors: StepUpFactors;
}

/**
 * For form actions: `null` when step-up is satisfied (or the soft gate
 * applies), otherwise the challenge to return to the page. Same decisions as
 * {@link stepUpSatisfied}.
 */
export async function stepUpChallenge(event: RequestEvent): Promise<StepUpChallenge | null> {
	const { user, session } = event.locals;
	const none: StepUpChallenge = {
		stepUpRequired: true,
		stepUpFactors: { totp: false, passkey: false },
	};
	if (!user) return none;
	if (!session) return null; // API-key / non-interactive caller — step-up N/A
	const factors = await getStepUpFactors(event.locals.db, user.id);
	if (!factors.totp && !factors.passkey) {
		return (await teamEnforcesMfa(event.locals.db, user.teamId)) ? none : null;
	}
	if (verifyStepUp(event.cookies.get(STEP_UP_COOKIE), session.id)) return null;
	return { stepUpRequired: true, stepUpFactors: factors };
}

/**
 * Non-throwing check for form actions: true when step-up is satisfied (or the
 * soft gate applies). Under enforce-MFA a factor-less caller is NOT satisfied.
 */
export async function stepUpSatisfied(event: RequestEvent): Promise<boolean> {
	const { user, session } = event.locals;
	if (!user) return false;
	if (!session) return true; // API-key / non-interactive caller — step-up N/A
	const disposition = await stepUpDisposition(event.locals.db, user.id, user.teamId);
	if (disposition === 'pass') return true;
	if (disposition === 'block') return false;
	return verifyStepUp(event.cookies.get(STEP_UP_COOKIE), session.id) !== null;
}

/**
 * Gate for JSON API routes: throws 401 if unauthenticated, or a 403 with
 * `code: 'step_up_required'` if a step-up factor exists but hasn't been verified.
 * Under enforce-MFA, a factor-less caller is rejected with
 * `code: 'step_up_factor_required'` (must enrol a local factor — A3-M-4).
 * Non-interactive (API-key, no session) callers are not gated.
 */
export async function requireStepUp(event: RequestEvent): Promise<void> {
	const { user, session } = event.locals;
	if (!user) throw error(401, 'Unauthorized');
	if (!session) return; // API-key / non-interactive caller — step-up N/A
	const disposition = await stepUpDisposition(event.locals.db, user.id, user.teamId);
	if (disposition === 'pass') return; // soft gate (enforce-MFA off)
	if (disposition === 'block') {
		throw error(403, 'A second factor is required for this action. Please enrol one first.', {
			code: 'step_up_factor_required',
		});
	}
	if (!verifyStepUp(event.cookies.get(STEP_UP_COOKIE), session.id)) {
		throw error(403, 'Re-verification required', { code: 'step_up_required' });
	}
}
