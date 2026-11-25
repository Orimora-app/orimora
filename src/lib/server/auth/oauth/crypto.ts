import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '#lib/server/config.ts';
import { OAUTH_SCOPES, type OAuthScope } from '#lib/server/db/schema/index.ts';

/**
 * Shared crypto + scope helpers for the MCP OAuth authorization server.
 *
 * Secrets (auth codes, access + refresh tokens) are high-entropy random
 * strings; we persist only their HMAC-SHA256 hash so a DB dump alone cannot
 * be replayed (the HMAC key lives in env, separate from the row store —
 * blast-radius separation, mirroring api-keys hashing).
 */

/** Access tokens carry this prefix so the resource server can branch fast. */
export const ACCESS_TOKEN_PREFIX = 'mcp_';
/** Refresh tokens carry a distinct prefix (never accepted at the resource server). */
export const REFRESH_TOKEN_PREFIX = 'mcr_';

/** HMAC-SHA256(secret, raw) → hex. Used for code/token hashing at rest. */
export function hashOAuthSecret(raw: string): string {
	return createHmac('sha256', config.oauth.tokenSecret).update(raw).digest('hex');
}

/** 32 bytes of base64url randomness (no padding). */
function randomToken(): string {
	return randomBytes(32).toString('base64url');
}

/** Public client identifier handed out at DCR. */
export function generateClientId(): string {
	return randomBytes(24).toString('base64url');
}

/** Raw authorization code (returned to the client, only its hash is stored). */
export function generateAuthorizationCode(): string {
	return randomToken();
}

/** Raw access token incl. prefix, plus the short display prefix to persist. */
export function generateAccessToken(): { token: string; prefix: string } {
	const token = ACCESS_TOKEN_PREFIX + randomToken();
	return { token, prefix: token.slice(0, 12) };
}

/** Raw refresh token incl. prefix. */
export function generateRefreshToken(): string {
	return REFRESH_TOKEN_PREFIX + randomToken();
}

/**
 * Verify a PKCE `code_verifier` against the stored `code_challenge` using the
 * S256 method (RFC 7636 §4.6): BASE64URL(SHA256(verifier)) === challenge.
 * Constant-time compare on the derived challenge.
 */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
	const derived = createHash('sha256').update(verifier).digest('base64url');
	const a = Buffer.from(derived);
	const b = Buffer.from(challenge);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/**
 * Canonicalise a space-separated scope string: split, drop unknown/empty,
 * dedupe, sort. Used so consent-scope comparison is order-independent and a
 * client can never widen its grant by reordering.
 */
export function canonicalScope(scope: string | null | undefined): string {
	if (!scope) return '';
	const valid = new Set<string>(OAUTH_SCOPES);
	const tokens = scope
		.split(/\s+/)
		.map((s) => s.trim())
		.filter((s) => s.length > 0 && valid.has(s));
	return Array.from(new Set(tokens)).sort().join(' ');
}

/** True when `requested` is a (non-empty) subset of `granted`. */
export function isScopeSubset(requested: string, granted: string): boolean {
	const grantedSet = new Set(canonicalScope(granted).split(' ').filter(Boolean));
	const reqTokens = canonicalScope(requested).split(' ').filter(Boolean);
	if (reqTokens.length === 0) return false;
	return reqTokens.every((t) => grantedSet.has(t));
}

/** Map an OAuth scope string to the api-key-style scope array used by MCP tools. */
export function oauthScopesToApiScopes(scope: string): ('read' | 'write')[] {
	const tokens = new Set(canonicalScope(scope).split(' ').filter(Boolean) as OAuthScope[]);
	const out: ('read' | 'write')[] = [];
	if (tokens.has('mcp:read') || tokens.has('mcp:write')) out.push('read');
	if (tokens.has('mcp:write')) out.push('write');
	return out;
}
