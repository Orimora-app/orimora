import { createHmac, timingSafeEqual } from 'crypto';
import { config, isProd } from '#lib/server/config.ts';
import type { AuthMethod } from './session';

/**
 * Stateless "passed factor 1, awaiting TOTP" cookie (E2.5).
 *
 * Carries only `{ userId, exp, authMethod }`, HMAC-signed with the session secret.
 * `authMethod` is how the first factor was passed, so the session created after
 * the second factor records the real sign-in path. It is NOT a session — the real session is created only after the second factor succeeds,
 * preserving `createLoginSession`'s fixation guarantee. The cookie alone is
 * useless without a valid TOTP/backup code, and it expires in 5 minutes.
 */
export const MFA_PENDING_COOKIE = 'mfa_pending';
const TTL_MS = 5 * 60 * 1000;

function sign(payload: string): string {
	return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
}

/** First factors that can end in the TOTP step. `sso` and `passkey` never do. */
const PENDING_AUTH_METHODS = ['magic_link', 'oauth_social', 'sso_no_mfa'] as const;
export type PendingAuthMethod = Extract<AuthMethod, (typeof PENDING_AUTH_METHODS)[number]>;

export interface MfaPending {
	userId: string;
	authMethod: PendingAuthMethod;
}

function isPendingAuthMethod(value: string): value is PendingAuthMethod {
	return (PENDING_AUTH_METHODS as readonly string[]).includes(value);
}

/** Builds the signed cookie value for a user. */
export function signMfaPending(
	userId: string,
	authMethod: PendingAuthMethod = 'magic_link'
): string {
	const payload = `${userId}.${Date.now() + TTL_MS}.${authMethod}`;
	return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

/** Returns the userId for a valid, unexpired cookie, else null. */
export function verifyMfaPending(value: string | undefined): string | null {
	return readMfaPending(value)?.userId ?? null;
}

/** Returns the pending sign-in for a valid, unexpired cookie, else null. */
export function readMfaPending(value: string | undefined): MfaPending | null {
	if (!value) return null;
	const dot = value.lastIndexOf('.');
	if (dot < 0) return null;
	const encodedPayload = value.slice(0, dot);
	const sig = value.slice(dot + 1);
	let payload: string;
	try {
		payload = Buffer.from(encodedPayload, 'base64url').toString();
	} catch {
		return null;
	}
	const expected = sign(payload);
	const a = Buffer.from(sig);
	const b = Buffer.from(expected);
	if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
	const [userId, expStr, method] = payload.split('.');
	if (!userId || !expStr) return null;
	if (Number(expStr) < Date.now()) return null;
	// A cookie signed before the method was recorded came from the magic-link path.
	const authMethod = method ?? 'magic_link';
	if (!isPendingAuthMethod(authMethod)) return null;
	return { userId, authMethod };
}

export function mfaPendingCookieOptions() {
	return {
		path: '/',
		httpOnly: true,
		secure: isProd,
		sameSite: 'lax' as const,
		maxAge: Math.floor(TTL_MS / 1000),
	};
}
