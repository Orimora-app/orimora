import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	oauthClients,
	OAUTH_DEFAULT_SCOPE,
	type OAuthClient,
} from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { config } from '#lib/server/config.ts';
import { generateClientId, canonicalScope } from './crypto';

/**
 * Dynamic Client Registration (RFC 7591) — service layer.
 *
 * Phase 1 registers PUBLIC clients only (no client_secret,
 * token_endpoint_auth_method=none). The single security-relevant input is the
 * redirect-URI set: it is the open-redirect / token-exfiltration surface, so it
 * is validated strictly here and matched EXACTLY (never by prefix) at /authorize.
 */

const MAX_CLIENT_NAME = 128;
const MAX_REDIRECT_URIS = 10;

/** RFC 7591 §3.2.2 error codes we emit. */
export type RegistrationErrorCode = 'invalid_redirect_uri' | 'invalid_client_metadata';

export class ClientRegistrationError extends Error {
	constructor(
		public readonly code: RegistrationErrorCode,
		message: string
	) {
		super(message);
		this.name = 'ClientRegistrationError';
	}
}

export interface RegisterClientInput {
	clientName: unknown;
	redirectUris: unknown;
	scope?: unknown;
	tokenEndpointAuthMethod?: unknown;
	softwareId?: unknown;
	softwareVersion?: unknown;
}

/** Allowed custom redirect schemes, normalised to URL `protocol` form (`claude:`). */
function allowedAppProtocols(): Set<string> {
	return new Set(config.oauth.allowedAppSchemes.map((s) => s.replace(/:?\/*$/, '') + ':'));
}

/**
 * A redirect URI is acceptable when it is:
 *  - `https://…` (any host), or
 *  - `http://localhost` / `http://127.0.0.1` (native loopback, RFC 8252 §7.3), or
 *  - a configured private-use scheme such as `claude://…` (RFC 8252 §7.1).
 * Everything else (notably `javascript:` / `data:` / `http://` remote) is rejected.
 */
export function isAllowedRedirectUri(uri: string): boolean {
	if (typeof uri !== 'string' || uri.length === 0 || uri.length > 2048) return false;
	let u: URL;
	try {
		u = new URL(uri);
	} catch {
		return false;
	}
	if (u.protocol === 'https:') return u.hostname.length > 0;
	if (u.protocol === 'http:') return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
	return allowedAppProtocols().has(u.protocol);
}

function asString(v: unknown): string | undefined {
	return typeof v === 'string' ? v : undefined;
}

/** Validate + normalise a DCR request. Throws ClientRegistrationError on bad input. */
export function validateRegistration(input: RegisterClientInput): {
	clientName: string;
	redirectUris: string[];
	scope: string;
	softwareId: string | null;
	softwareVersion: string | null;
} {
	const clientName = asString(input.clientName)?.trim();
	if (!clientName) {
		throw new ClientRegistrationError('invalid_client_metadata', 'client_name is required');
	}
	if (clientName.length > MAX_CLIENT_NAME) {
		throw new ClientRegistrationError(
			'invalid_client_metadata',
			`client_name exceeds ${MAX_CLIENT_NAME} characters`
		);
	}

	if (!Array.isArray(input.redirectUris) || input.redirectUris.length === 0) {
		throw new ClientRegistrationError(
			'invalid_redirect_uri',
			'redirect_uris must be a non-empty array'
		);
	}
	if (input.redirectUris.length > MAX_REDIRECT_URIS) {
		throw new ClientRegistrationError(
			'invalid_redirect_uri',
			`at most ${MAX_REDIRECT_URIS} redirect_uris allowed`
		);
	}
	const redirectUris = input.redirectUris.map((u) => String(u));
	for (const uri of redirectUris) {
		if (!isAllowedRedirectUri(uri)) {
			throw new ClientRegistrationError(
				'invalid_redirect_uri',
				`redirect_uri not allowed: ${uri}`
			);
		}
	}

	// Phase 1: public clients only.
	const authMethod = asString(input.tokenEndpointAuthMethod);
	if (authMethod !== undefined && authMethod !== 'none') {
		throw new ClientRegistrationError(
			'invalid_client_metadata',
			'only token_endpoint_auth_method=none (public client) is supported'
		);
	}

	// Scope: requested ∩ supported, defaulting to the full MCP scope.
	const requested = asString(input.scope);
	const scope = requested ? canonicalScope(requested) : OAUTH_DEFAULT_SCOPE;
	if (scope.length === 0) {
		throw new ClientRegistrationError(
			'invalid_client_metadata',
			'scope contains no supported values (mcp:read, mcp:write)'
		);
	}

	return {
		clientName,
		redirectUris,
		scope,
		softwareId: asString(input.softwareId) ?? null,
		softwareVersion: asString(input.softwareVersion) ?? null,
	};
}

/** Persist a validated registration and return the created client. */
export async function registerClient(db: DbOrTx, input: RegisterClientInput): Promise<OAuthClient> {
	const v = validateRegistration(input);
	const clientId = generateClientId();
	const [client] = await db
		.insert(oauthClients)
		.values({
			clientId,
			clientName: v.clientName,
			redirectUris: v.redirectUris,
			scope: v.scope,
			tokenEndpointAuthMethod: 'none',
			softwareId: v.softwareId,
			softwareVersion: v.softwareVersion,
		})
		.returning();
	return client!;
}

/** Look up a client by its public client_id. */
export async function getClientById(db: DbOrTx, clientId: string): Promise<OAuthClient | null> {
	const [client] = await db
		.select()
		.from(oauthClients)
		.where(eq(oauthClients.clientId, clientId))
		.limit(1);
	return client ?? null;
}
