import { config, isProd } from '$lib/server/config';

/** PKCE state / verifier cookies (seconds). */
export const OAUTH_PKCE_COOKIE_MAX_AGE = 600;

export const GOOGLE_OAUTH_STATE_COOKIE = 'oauth_google_state';
export const GOOGLE_OAUTH_VERIFIER_COOKIE = 'oauth_google_code_verifier';
export const MICROSOFT_OAUTH_STATE_COOKIE = 'oauth_microsoft_state';
export const MICROSOFT_OAUTH_VERIFIER_COOKIE = 'oauth_microsoft_code_verifier';
export const OIDC_OAUTH_STATE_COOKIE = 'oauth_oidc_state';
export const OIDC_OAUTH_VERIFIER_COOKIE = 'oauth_oidc_code_verifier';
/** Carries the resolved per-team provider id from OIDC init → callback. */
export const OIDC_OAUTH_TEAM_COOKIE = 'oauth_oidc_team';
export const OAUTH_NEXT_COOKIE = 'oauth_next';

/**
 * Base options for OAuth PKCE cookies (httpOnly, short-lived).
 */
export function oauthPkceCookieOptions(): {
	path: string;
	httpOnly: boolean;
	secure: boolean;
	sameSite: 'lax';
	maxAge: number;
} {
	return {
		path: '/',
		httpOnly: true,
		secure: isProd,
		sameSite: 'lax',
		maxAge: OAUTH_PKCE_COOKIE_MAX_AGE,
	};
}

const MAX_OAUTH_NEXT_LEN = 2048;

/**
 * Allows only same-origin relative paths after login (blocks open redirects).
 *
 * Closes F-01-018 (P2 Security): pre-fix only rejected the `//` protocol-relative
 * prefix. Chrome, Firefox and Safari all normalise `\` to `/` when parsing
 * the `Location` header, so `/\evil.com` would redirect to `evil.com` — a
 * classic open-redirect bypass missed by the pre-fix check. Also blocks the
 * URL-encoded form `%5C` (case-insensitive) and rejects backslashes anywhere
 * in the path as defense-in-depth (no legitimate internal route contains one).
 */
export function isSafeOAuthRedirectPath(next: string): boolean {
	if (next.length === 0 || next.length > MAX_OAUTH_NEXT_LEN) return false;
	if (next.includes('\\')) return false;
	if (/%5c/i.test(next)) return false;
	// Browsers strip tab and newline while parsing a URL, so `/<TAB>/evil.example`
	// would become `//evil.example`. No internal route contains control characters.
	if (/%[01][0-9a-f]|%7f/i.test(next)) return false;
	for (let i = 0; i < next.length; i++) {
		const code = next.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return false;
	}
	if (!next.startsWith('/') || next.startsWith('//')) return false;
	return true;
}

/**
 * Strips trailing slash from app base URL for building redirect URIs.
 */
export function appBaseUrl(): string {
	return config.appUrl.replace(/\/$/, '');
}
