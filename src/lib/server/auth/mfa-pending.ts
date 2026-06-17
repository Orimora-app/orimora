import { createHmac, timingSafeEqual } from 'crypto';
import { config, isProd } from '$lib/server/config';

/**
 * Stateless "passed factor 1, awaiting TOTP" cookie (E2.5).
 *
 * Carries only `{ userId, exp }`, HMAC-signed with the session secret. It is NOT
 * a session — the real session is created only after the second factor succeeds,
 * preserving `createLoginSession`'s fixation guarantee. The cookie alone is
 * useless without a valid TOTP/backup code, and it expires in 5 minutes.
 */
export const MFA_PENDING_COOKIE = 'mfa_pending';
const TTL_MS = 5 * 60 * 1000;

function sign(payload: string): string {
	return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
}

/** Builds the signed cookie value for a user. */
export function signMfaPending(userId: string): string {
	const payload = `${userId}.${Date.now() + TTL_MS}`;
	return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

/** Returns the userId for a valid, unexpired cookie, else null. */
export function verifyMfaPending(value: string | undefined): string | null {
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
	const [userId, expStr] = payload.split('.');
	if (!userId || !expStr) return null;
	if (Number(expStr) < Date.now()) return null;
	return userId;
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
