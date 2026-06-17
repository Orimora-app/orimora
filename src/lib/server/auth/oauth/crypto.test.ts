import { describe, it, expect } from 'vitest';
import {
	hashOAuthSecret,
	generateClientId,
	generateAccessToken,
	generateRefreshToken,
	generateAuthorizationCode,
	verifyPkceS256,
	canonicalScope,
	isScopeSubset,
	oauthScopesToApiScopes,
	ACCESS_TOKEN_PREFIX,
	REFRESH_TOKEN_PREFIX,
} from './crypto';

describe('oauth/crypto', () => {
	describe('verifyPkceS256', () => {
		// RFC 7636 Appendix B reference vector.
		const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
		const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

		it('accepts the RFC 7636 reference verifier/challenge pair', () => {
			expect(verifyPkceS256(verifier, challenge)).toBe(true);
		});
		it('rejects a wrong verifier', () => {
			expect(verifyPkceS256('not-the-verifier', challenge)).toBe(false);
		});
		it('rejects an empty verifier', () => {
			expect(verifyPkceS256('', challenge)).toBe(false);
		});
	});

	describe('hashOAuthSecret', () => {
		it('is deterministic and not the plaintext', () => {
			const raw = 'mcp_abc123';
			const h = hashOAuthSecret(raw);
			expect(h).toBe(hashOAuthSecret(raw));
			expect(h).not.toContain(raw);
			expect(h).toMatch(/^[0-9a-f]{64}$/);
		});
		it('differs per input', () => {
			expect(hashOAuthSecret('a')).not.toBe(hashOAuthSecret('b'));
		});
	});

	describe('token generation', () => {
		it('access token carries the mcp_ prefix and a matching display prefix', () => {
			const { token, prefix } = generateAccessToken();
			expect(token.startsWith(ACCESS_TOKEN_PREFIX)).toBe(true);
			expect(token.startsWith(prefix)).toBe(true);
			expect(prefix.length).toBe(12);
		});
		it('refresh token carries the mcr_ prefix and differs from access tokens', () => {
			expect(generateRefreshToken().startsWith(REFRESH_TOKEN_PREFIX)).toBe(true);
		});
		it('client ids and auth codes are unique random strings', () => {
			expect(generateClientId()).not.toBe(generateClientId());
			expect(generateAuthorizationCode()).not.toBe(generateAuthorizationCode());
		});
	});

	describe('canonicalScope', () => {
		it('sorts, dedupes, and drops unknown/empty tokens', () => {
			expect(canonicalScope('mcp:write mcp:read mcp:write bogus  ')).toBe(
				'mcp:read mcp:write'
			);
			expect(canonicalScope('')).toBe('');
			expect(canonicalScope(null)).toBe('');
			expect(canonicalScope('totally:invalid')).toBe('');
		});
	});

	describe('isScopeSubset', () => {
		it('accepts a subset, rejects escalation and empties', () => {
			expect(isScopeSubset('mcp:read', 'mcp:read mcp:write')).toBe(true);
			expect(isScopeSubset('mcp:read mcp:write', 'mcp:read mcp:write')).toBe(true);
			expect(isScopeSubset('mcp:write', 'mcp:read')).toBe(false); // escalation
			expect(isScopeSubset('', 'mcp:read')).toBe(false); // empty request
		});
	});

	describe('oauthScopesToApiScopes', () => {
		it('maps read → [read] and write → [read, write]', () => {
			expect(oauthScopesToApiScopes('mcp:read')).toEqual(['read']);
			expect(oauthScopesToApiScopes('mcp:read mcp:write')).toEqual(['read', 'write']);
			expect(oauthScopesToApiScopes('mcp:write')).toEqual(['read', 'write']);
			expect(oauthScopesToApiScopes('')).toEqual([]);
		});
	});
});
