import { oauthIssuer } from '#lib/server/config.ts';
import { OAUTH_SCOPES } from '#lib/server/db/schema/index.ts';

/**
 * OAuth discovery metadata (RFC 9728 + RFC 8414). Pure builders so the hook
 * that serves `/.well-known/oauth-*` stays a thin transport layer and the JSON
 * shape is unit-testable. All URLs are derived from the canonical issuer
 * (`APP_URL`); they MUST share the issuer's origin per RFC 8414 §2.
 */

/** RFC 9728 — Protected Resource Metadata for the MCP resource. */
export function protectedResourceMetadata(): Record<string, unknown> {
	const issuer = oauthIssuer();
	return {
		resource: `${issuer}/api/mcp`,
		authorization_servers: [issuer],
		bearer_methods_supported: ['header'],
		scopes_supported: [...OAUTH_SCOPES],
		resource_documentation: `${issuer}/docs/guides/mcp`,
	};
}

/** RFC 8414 — Authorization Server Metadata. */
export function authorizationServerMetadata(): Record<string, unknown> {
	const issuer = oauthIssuer();
	return {
		issuer,
		authorization_endpoint: `${issuer}/oauth/authorize`,
		token_endpoint: `${issuer}/oauth/token`,
		registration_endpoint: `${issuer}/oauth/register`,
		revocation_endpoint: `${issuer}/oauth/revoke`,
		response_types_supported: ['code'],
		grant_types_supported: ['authorization_code', 'refresh_token'],
		code_challenge_methods_supported: ['S256'],
		token_endpoint_auth_methods_supported: ['none'],
		scopes_supported: [...OAUTH_SCOPES],
		service_documentation: `${issuer}/docs/guides/mcp`,
	};
}

/** Absolute URL of the protected-resource metadata doc (for `resource_metadata=`). */
export function protectedResourceMetadataUrl(): string {
	return `${oauthIssuer()}/.well-known/oauth-protected-resource`;
}
