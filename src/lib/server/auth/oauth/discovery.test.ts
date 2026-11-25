import { describe, it, expect } from 'vitest';
import {
	protectedResourceMetadata,
	authorizationServerMetadata,
	protectedResourceMetadataUrl,
} from './discovery';
import { oauthIssuer } from '#lib/server/config.ts';

describe('oauth/discovery', () => {
	const issuer = oauthIssuer();

	it('protected-resource metadata (RFC 9728) has the required fields', () => {
		const m = protectedResourceMetadata();
		expect(m.resource).toBe(`${issuer}/api/mcp`);
		expect(m.authorization_servers).toEqual([issuer]);
		expect(m.bearer_methods_supported).toEqual(['header']);
		expect(m.scopes_supported).toEqual(['mcp:read', 'mcp:write']);
		expect(m.resource_documentation).toBe(`${issuer}/docs/guides/mcp`);
	});

	it('authorization-server metadata (RFC 8414) advertises code + PKCE S256 + public client', () => {
		const m = authorizationServerMetadata();
		expect(m.issuer).toBe(issuer);
		expect(m.authorization_endpoint).toBe(`${issuer}/oauth/authorize`);
		expect(m.token_endpoint).toBe(`${issuer}/oauth/token`);
		expect(m.registration_endpoint).toBe(`${issuer}/oauth/register`);
		expect(m.revocation_endpoint).toBe(`${issuer}/oauth/revoke`);
		expect(m.response_types_supported).toEqual(['code']);
		expect(m.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
		expect(m.code_challenge_methods_supported).toEqual(['S256']);
		expect(m.token_endpoint_auth_methods_supported).toEqual(['none']);
	});

	it('every advertised URL shares the issuer origin (RFC 8414 §2)', () => {
		const issuerOrigin = new URL(issuer).origin;
		const urls = [
			...Object.values(authorizationServerMetadata()),
			...Object.values(protectedResourceMetadata()),
			protectedResourceMetadataUrl(),
		]
			.flat()
			.filter((v): v is string => typeof v === 'string' && v.startsWith('http'));
		expect(urls.length).toBeGreaterThan(0);
		for (const u of urls) {
			expect(new URL(u).origin).toBe(issuerOrigin);
		}
	});

	it('protectedResourceMetadataUrl points at the well-known doc', () => {
		expect(protectedResourceMetadataUrl()).toBe(
			`${issuer}/.well-known/oauth-protected-resource`
		);
	});
});
