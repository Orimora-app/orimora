import type { DbOrTx } from '#lib/server/db/index.ts';
import { and, eq, isNull } from 'drizzle-orm';
import {
	oauthAuthorizationCodes,
	oauthConsents,
	type OAuthClient,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { getClientById } from './client-registration';
import {
	canonicalScope,
	isScopeSubset,
	generateAuthorizationCode,
	hashOAuthSecret,
} from './crypto';

/**
 * Authorization endpoint (RFC 6749 §4.1 + PKCE RFC 7636) — service layer.
 *
 * Validation order matters for safety: the client + redirect_uri are resolved
 * and EXACT-matched FIRST, because only once we trust the redirect_uri may we
 * bounce OAuth errors back to it. Anything wrong with the client/redirect_uri
 * itself must surface on a local error page, never via a redirect (open-redirect
 * guard).
 */

export type AuthorizeErrorCode =
	'invalid_request' | 'unsupported_response_type' | 'invalid_scope' | 'access_denied';

export class AuthorizeError extends Error {
	constructor(
		public readonly code: AuthorizeErrorCode,
		message: string,
		/** When false, the error must be shown locally (untrusted redirect_uri). */
		public readonly redirectable: boolean
	) {
		super(message);
		this.name = 'AuthorizeError';
	}
}

/** Raised when the client/redirect_uri itself is invalid → render locally. */
export class InvalidClientError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'InvalidClientError';
	}
}

export interface AuthorizeRequest {
	responseType: string | null;
	clientId: string | null;
	redirectUri: string | null;
	codeChallenge: string | null;
	codeChallengeMethod: string | null;
	scope: string | null;
	state: string | null;
}

export interface ValidatedAuthorizeRequest {
	client: OAuthClient;
	redirectUri: string;
	scope: string;
	codeChallenge: string;
	state: string | null;
}

/**
 * Validate an /authorize request. Throws InvalidClientError when the client or
 * redirect_uri is untrustworthy (→ local error page) and AuthorizeError
 * otherwise (→ may be redirected back to the client with ?error=).
 */
export async function validateAuthorizeRequest(
	db: DbOrTx,
	req: AuthorizeRequest
): Promise<ValidatedAuthorizeRequest> {
	// 1. Client must exist.
	if (!req.clientId) throw new InvalidClientError('client_id is required');
	const client = await getClientById(db, req.clientId);
	if (!client) throw new InvalidClientError('unknown client_id');

	// 2. redirect_uri must EXACTLY match a registered URI (no prefix match).
	if (!req.redirectUri || !client.redirectUris.includes(req.redirectUri)) {
		throw new InvalidClientError('redirect_uri does not match a registered URI');
	}
	const redirectUri = req.redirectUri;

	// From here errors are redirectable back to the (trusted) redirect_uri.
	// 3. response_type.
	if (req.responseType !== 'code') {
		throw new AuthorizeError(
			'unsupported_response_type',
			'only response_type=code is supported',
			true
		);
	}

	// 4. PKCE is mandatory, S256 only.
	if (!req.codeChallenge || req.codeChallengeMethod !== 'S256') {
		throw new AuthorizeError(
			'invalid_request',
			'PKCE required: code_challenge with code_challenge_method=S256',
			true
		);
	}

	// 5. Scope: default to the client's full grant; must be a subset of it.
	const requested = req.scope ? canonicalScope(req.scope) : client.scope;
	if (requested.length === 0) {
		throw new AuthorizeError('invalid_scope', 'requested scope is empty or unsupported', true);
	}
	if (!isScopeSubset(requested, client.scope)) {
		throw new AuthorizeError('invalid_scope', 'requested scope exceeds the client grant', true);
	}

	return {
		client,
		redirectUri,
		scope: requested,
		codeChallenge: req.codeChallenge,
		state: req.state,
	};
}

/**
 * True when the user has already consented to this client for a scope that
 * covers the requested scope (skip the consent prompt). Revoked consents
 * don't count.
 */
export async function hasValidConsent(
	db: DbOrTx,
	userId: string,
	clientId: string,
	requestedScope: string
): Promise<boolean> {
	const [consent] = await db
		.select()
		.from(oauthConsents)
		.where(
			and(
				eq(oauthConsents.userId, userId),
				eq(oauthConsents.clientId, clientId),
				isNull(oauthConsents.revokedAt)
			)
		)
		.limit(1);
	if (!consent) return false;
	return isScopeSubset(requestedScope, consent.scope);
}

/** Upsert the (user, client) consent to the (canonical) granted scope. */
export async function recordConsent(
	db: DbOrTx,
	userId: string,
	clientId: string,
	scope: string
): Promise<void> {
	const canonical = canonicalScope(scope);
	await db
		.insert(oauthConsents)
		.values({ userId, clientId, scope: canonical, revokedAt: null })
		.onConflictDoUpdate({
			target: [oauthConsents.userId, oauthConsents.clientId],
			set: { scope: canonical, grantedAt: new Date(), revokedAt: null },
		});
}

/**
 * Mint a single-use authorization code bound to (user, team, client, redirect,
 * scope, PKCE challenge). Returns the RAW code (only its hash is stored).
 */
export async function issueAuthorizationCode(
	db: DbOrTx,
	params: {
		client: OAuthClient;
		userId: string;
		teamId: string;
		redirectUri: string;
		scope: string;
		codeChallenge: string;
	}
): Promise<string> {
	const code = generateAuthorizationCode();
	await db.insert(oauthAuthorizationCodes).values({
		codeHash: hashOAuthSecret(code),
		clientId: params.client.clientId,
		userId: params.userId,
		teamId: params.teamId,
		redirectUri: params.redirectUri,
		scope: canonicalScope(params.scope),
		codeChallenge: params.codeChallenge,
		codeChallengeMethod: 'S256',
		expiresAt: new Date(Date.now() + config.oauth.authCodeTtlSeconds * 1000),
	});
	return code;
}

/** Build a redirect URL appending `code`+`state` (success) to the redirect_uri. */
export function buildSuccessRedirect(
	redirectUri: string,
	code: string,
	state: string | null
): string {
	const u = new URL(redirectUri);
	u.searchParams.set('code', code);
	if (state !== null) u.searchParams.set('state', state);
	return u.toString();
}

/**
 * Validates a (clientId, redirectUri) pair for the `/oauth/redirecting`
 * interstitial: the client exists and the URI EXACTLY matches a registered one
 * (same open-redirect guard as `validateAuthorizeRequest`). Returns the client
 * name for the UI, or `null` — fail-closed.
 */
export async function resolveTrustedRedirect(
	db: DbOrTx,
	clientId: string,
	redirectUri: string
): Promise<{ clientName: string } | null> {
	const client = await getClientById(db, clientId);
	if (!client || !client.redirectUris.includes(redirectUri)) return null;
	return { clientName: client.clientName };
}

/** Build a redirect URL appending an OAuth `error`+`state` to the redirect_uri. */
export function buildErrorRedirect(
	redirectUri: string,
	code: AuthorizeErrorCode,
	description: string,
	state: string | null
): string {
	const u = new URL(redirectUri);
	u.searchParams.set('error', code);
	u.searchParams.set('error_description', description);
	if (state !== null) u.searchParams.set('state', state);
	return u.toString();
}
