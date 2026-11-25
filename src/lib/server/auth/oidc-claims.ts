import { decodeIdToken } from 'arctic';
import { z } from 'zod';

/**
 * Validation of an OIDC ID token and of what a sign-in may take from it.
 *
 * The token arrives over TLS straight from the token endpoint, so its signature
 * is not checked (OpenID Connect Core 3.1.3.7 allows that for the code flow).
 * Everything else is: a token that fails any check ends the sign-in. There is no
 * second way to an identity. Falling back to the userinfo endpoint on a failed
 * check is what let a multi-tenant issuer vouch for an address it does not own.
 */

export type IdTokenRejection =
	| 'missing'
	| 'malformed'
	| 'issuer'
	| 'audience'
	| 'nonce'
	| 'expired'
	| 'subject'
	| 'userinfo_subject';

/** The sign-in is refused. `reason` is safe to log; it carries no claim values. */
export class IdTokenError extends Error {
	constructor(readonly reason: IdTokenRejection) {
		super(`ID token rejected: ${reason}`);
		this.name = 'IdTokenError';
	}
}

export interface IdTokenExpectation {
	/** Accepted `iss` values; a single trailing slash is not significant. */
	issuers: readonly string[];
	clientId: string;
	/** The value this browser sent with the authorization request. */
	nonce: string;
	/** Injected for tests; defaults to the current time. */
	now?: Date;
}

/** What a sign-in may rely on. `subject` is the provider's stable id for the account. */
export interface ExternalIdentity {
	subject: string;
	email: string | null;
	/** `null` when the provider does not say. */
	emailVerified: boolean | null;
	name?: string;
}

const emailSchema = z.string().email();

function withoutTrailingSlash(value: string): string {
	return value.replace(/\/$/, '');
}

function audiences(claims: Record<string, unknown>): string[] {
	const aud = claims.aud;
	if (typeof aud === 'string') return [aud];
	return Array.isArray(aud) ? aud.filter((entry) => typeof entry === 'string') : [];
}

/**
 * Returns the claims of an ID token that passed every check.
 *
 * @throws {IdTokenError} the token is absent, unreadable, or fails a check.
 */
export function verifyIdToken(
	idToken: string | null,
	expected: IdTokenExpectation
): Record<string, unknown> {
	if (!idToken) throw new IdTokenError('missing');

	let claims: Record<string, unknown>;
	try {
		claims = decodeIdToken(idToken) as Record<string, unknown>;
	} catch {
		throw new IdTokenError('malformed');
	}

	const issuer = typeof claims.iss === 'string' ? withoutTrailingSlash(claims.iss) : null;
	if (!issuer || !expected.issuers.map(withoutTrailingSlash).includes(issuer)) {
		throw new IdTokenError('issuer');
	}

	const aud = audiences(claims);
	if (!aud.includes(expected.clientId)) throw new IdTokenError('audience');
	// With several audiences the token must name this client as the party it
	// was issued to (OpenID Connect Core 3.1.3.7, steps 4 and 5).
	if (aud.length > 1 && claims.azp !== expected.clientId) throw new IdTokenError('audience');
	if (claims.azp !== undefined && claims.azp !== expected.clientId) {
		throw new IdTokenError('audience');
	}

	if (claims.nonce !== expected.nonce) throw new IdTokenError('nonce');

	const now = (expected.now ?? new Date()).getTime() / 1000;
	if (typeof claims.exp !== 'number' || claims.exp <= now) throw new IdTokenError('expired');

	if (typeof claims.sub !== 'string' || claims.sub.length === 0) {
		throw new IdTokenError('subject');
	}
	return claims;
}

function readEmail(source: Record<string, unknown>): string | null {
	const parsed = emailSchema.safeParse(source.email);
	return parsed.success ? parsed.data : null;
}

function readEmailVerified(source: Record<string, unknown>): boolean | null {
	const value = source.email_verified;
	if (typeof value === 'boolean') return value;
	// Some providers send the claim as a string.
	if (value === 'true') return true;
	if (value === 'false') return false;
	return null;
}

function readName(source: Record<string, unknown>): string | undefined {
	for (const key of ['name', 'preferred_username']) {
		const value = source[key];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return undefined;
}

/**
 * The identity a verified ID token carries, completed from the userinfo
 * response when the token has no address.
 *
 * Userinfo is only ever a supplement to a token that already passed
 * {@link verifyIdToken}, and only when it speaks about the same subject
 * (OpenID Connect Core 5.3.2).
 *
 * @throws {IdTokenError} `userinfo_subject` when userinfo names another subject.
 */
export function identityFromClaims(
	claims: Record<string, unknown>,
	userinfo: Record<string, unknown> | null = null
): ExternalIdentity {
	const subject = claims.sub as string;
	const fromToken = readEmail(claims);
	if (fromToken !== null || userinfo === null) {
		return {
			subject,
			email: fromToken,
			emailVerified: fromToken === null ? null : readEmailVerified(claims),
			name: readName(claims),
		};
	}
	if (userinfo.sub !== subject) throw new IdTokenError('userinfo_subject');
	const fromUserinfo = readEmail(userinfo);
	return {
		subject,
		email: fromUserinfo,
		emailVerified: fromUserinfo === null ? null : readEmailVerified(userinfo),
		name: readName(claims) ?? readName(userinfo),
	};
}

/** True when a verified token still lacks an address and userinfo should be asked. */
export function needsUserinfo(claims: Record<string, unknown>): boolean {
	return readEmail(claims) === null;
}
