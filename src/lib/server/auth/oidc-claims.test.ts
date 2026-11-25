import { describe, expect, it } from 'vitest';
import {
	IdTokenError,
	identityFromClaims,
	needsUserinfo,
	verifyIdToken,
	type IdTokenRejection,
} from './oidc-claims';

const ISSUER = 'https://login.microsoftonline.com/3f2a1c9e-8b7d-4e6f-a5c4-1d2e3f4a5b6c/v2.0';
const CLIENT = 'client-abc';
const NONCE = 'nonce-123';
const NOW = new Date('2026-11-25T12:00:00Z');
const EXPECTED = { issuers: [ISSUER], clientId: CLIENT, nonce: NONCE, now: NOW };

/** An unsigned JWT; the signature is not part of what is under test. */
function token(claims: Record<string, unknown>): string {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.signature`;
}

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		iss: ISSUER,
		aud: CLIENT,
		nonce: NONCE,
		exp: NOW.getTime() / 1000 + 300,
		sub: 'subject-1',
		email: 'alice@example.com',
		...overrides,
	};
}

function rejection(idToken: string | null): IdTokenRejection | 'accepted' {
	try {
		verifyIdToken(idToken, EXPECTED);
		return 'accepted';
	} catch (err) {
		if (err instanceof IdTokenError) return err.reason;
		throw err;
	}
}

describe('verifyIdToken', () => {
	it('should return the claims of a valid token', () => {
		expect(verifyIdToken(token(validClaims()), EXPECTED).sub).toBe('subject-1');
	});

	it('should treat a trailing slash on the issuer as insignificant', () => {
		expect(rejection(token(validClaims({ iss: `${ISSUER}/` })))).toBe('accepted');
	});

	it('should accept this client among several audiences when azp names it', () => {
		const claims = validClaims({ aud: [CLIENT, 'other'], azp: CLIENT });
		expect(rejection(token(claims))).toBe('accepted');
	});

	it.each<[string, string | null, IdTokenRejection]>([
		['no token', null, 'missing'],
		['an unreadable token', 'not-a-jwt', 'malformed'],
		[
			'another tenant of the same provider',
			token(validClaims({ iss: 'https://login.microsoftonline.com/other-tenant/v2.0' })),
			'issuer',
		],
		['a missing issuer', token(validClaims({ iss: undefined })), 'issuer'],
		['another client as audience', token(validClaims({ aud: 'someone-else' })), 'audience'],
		[
			'several audiences without azp',
			token(validClaims({ aud: [CLIENT, 'other'] })),
			'audience',
		],
		['an azp naming another client', token(validClaims({ azp: 'other' })), 'audience'],
		['a nonce from another request', token(validClaims({ nonce: 'stale' })), 'nonce'],
		['a missing nonce', token(validClaims({ nonce: undefined })), 'nonce'],
		['an expired token', token(validClaims({ exp: NOW.getTime() / 1000 - 1 })), 'expired'],
		['a token without expiry', token(validClaims({ exp: undefined })), 'expired'],
		['a missing subject', token(validClaims({ sub: undefined })), 'subject'],
		['an empty subject', token(validClaims({ sub: '' })), 'subject'],
	])('should refuse %s', (_label, idToken, reason) => {
		expect(rejection(idToken)).toBe(reason);
	});
});

describe('identityFromClaims', () => {
	it('should take the address and its verification from the token', () => {
		const identity = identityFromClaims(
			validClaims({ email_verified: true, name: ' Alice ' }),
			{ sub: 'subject-1', email: 'mallory@example.com', email_verified: true }
		);
		expect(identity).toEqual({
			subject: 'subject-1',
			email: 'alice@example.com',
			emailVerified: true,
			name: 'Alice',
		});
	});

	it('should report an unknown verification state as null', () => {
		expect(identityFromClaims(validClaims()).emailVerified).toBeNull();
	});

	it('should read a verification flag sent as a string', () => {
		expect(identityFromClaims(validClaims({ email_verified: 'false' })).emailVerified).toBe(
			false
		);
	});

	it('should complete a token without address from userinfo about the same subject', () => {
		const claims = validClaims({ email: undefined });
		expect(needsUserinfo(claims)).toBe(true);
		const identity = identityFromClaims(claims, {
			sub: 'subject-1',
			email: 'alice@example.com',
			email_verified: true,
		});
		expect(identity.email).toBe('alice@example.com');
		expect(identity.emailVerified).toBe(true);
	});

	it('should refuse userinfo that speaks about another subject', () => {
		const claims = validClaims({ email: undefined });
		expect(() =>
			identityFromClaims(claims, { sub: 'subject-2', email: 'victim@example.com' })
		).toThrow(IdTokenError);
	});

	it('should leave the address empty when neither source has a valid one', () => {
		const claims = validClaims({ email: 'not-an-address' });
		expect(identityFromClaims(claims, { sub: 'subject-1' }).email).toBeNull();
	});
});
