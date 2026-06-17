import { describe, it, expect } from 'vitest';
import { useTestTransaction } from '../../../../tests/helpers/db';
import {
	isAllowedRedirectUri,
	validateRegistration,
	registerClient,
	ClientRegistrationError,
	getClientById,
} from './client-registration';

describe('oauth/client-registration', () => {
	describe('isAllowedRedirectUri', () => {
		it('accepts https, http loopback, and the claude:// app scheme', () => {
			expect(isAllowedRedirectUri('https://app.example.com/cb')).toBe(true);
			expect(isAllowedRedirectUri('http://localhost:1234/cb')).toBe(true);
			expect(isAllowedRedirectUri('http://127.0.0.1/cb')).toBe(true);
			expect(isAllowedRedirectUri('claude://oauth/callback')).toBe(true);
		});
		it('rejects remote http, dangerous schemes, and garbage', () => {
			expect(isAllowedRedirectUri('http://evil.example.com/cb')).toBe(false);
			expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
			expect(isAllowedRedirectUri('data:text/html,x')).toBe(false);
			expect(isAllowedRedirectUri('ftp://x/y')).toBe(false);
			expect(isAllowedRedirectUri('not a url')).toBe(false);
			expect(isAllowedRedirectUri('')).toBe(false);
		});
	});

	describe('validateRegistration', () => {
		const base = { clientName: 'My App', redirectUris: ['https://a.example/cb'] };

		it('accepts a minimal valid request and defaults the scope', () => {
			const v = validateRegistration(base);
			expect(v.clientName).toBe('My App');
			expect(v.scope).toBe('mcp:read mcp:write');
		});
		it('rejects a missing/blank client_name', () => {
			expect(() => validateRegistration({ ...base, clientName: '  ' })).toThrow(
				ClientRegistrationError
			);
		});
		it('rejects an overlong client_name', () => {
			expect(() => validateRegistration({ ...base, clientName: 'x'.repeat(200) })).toThrow(
				ClientRegistrationError
			);
		});
		it('rejects an empty redirect_uris array', () => {
			expect(() => validateRegistration({ ...base, redirectUris: [] })).toThrow(
				ClientRegistrationError
			);
		});
		it('rejects an invalid redirect_uri', () => {
			expect(() =>
				validateRegistration({ ...base, redirectUris: ['javascript:alert(1)'] })
			).toThrow(ClientRegistrationError);
		});
		it('rejects a non-public token_endpoint_auth_method', () => {
			expect(() =>
				validateRegistration({ ...base, tokenEndpointAuthMethod: 'client_secret_post' })
			).toThrow(ClientRegistrationError);
		});
		it('canonicalises requested scope and rejects an all-unknown scope', () => {
			expect(validateRegistration({ ...base, scope: 'mcp:write mcp:read' }).scope).toBe(
				'mcp:read mcp:write'
			);
			expect(() => validateRegistration({ ...base, scope: 'totally:bogus' })).toThrow(
				ClientRegistrationError
			);
		});
	});

	describe('registerClient (integration)', () => {
		const { getDb } = useTestTransaction();
		it('persists a client and can look it up by client_id', async () => {
			const db = getDb();
			const client = await registerClient(db, {
				clientName: 'Persisted App',
				redirectUris: ['https://x.example/cb', 'claude://cb'],
			});
			expect(client.clientId).toBeTruthy();
			expect(client.redirectUris).toEqual(['https://x.example/cb', 'claude://cb']);

			const fetched = await getClientById(db, client.clientId);
			expect(fetched?.clientName).toBe('Persisted App');
			expect(await getClientById(db, 'nonexistent')).toBeNull();
		});
	});
});
