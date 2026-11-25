import { describe, it, expect, beforeAll } from 'vitest';
import { getRedis } from '#lib/server/redis.ts';
import {
	generateSpMetadataXml,
	samlAcsUrl,
	samlSpEntityId,
	SAML_NAMEID_URN,
	buildSamlInstance,
} from './sp';
import { redisSamlCache } from './cache';
import type { SamlProviderConfig } from '#lib/server/services/identity-providers.ts';

/** Warm up the lazy ioredis connection (enableOfflineQueue=false races setup). */
async function warmRedis(): Promise<void> {
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		try {
			await getRedis().ping();
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 50));
		}
	}
}

const SAML_CONFIG: SamlProviderConfig = {
	idpEntityId: 'https://idp.example.com/entity',
	idpSsoUrl: 'https://idp.example.com/sso',
	idpCertPem: '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----',
	nameIdFormat: 'emailAddress',
};

describe('SAML SP helpers (E2.2 stage a)', () => {
	beforeAll(warmRedis);

	it('derives ACS + entityID URLs from the app base URL', () => {
		expect(samlAcsUrl()).toMatch(/\/auth\/saml\/acs$/);
		expect(samlSpEntityId()).toMatch(/\/auth\/saml\/metadata$/);
	});

	it('generates well-formed SP metadata advertising the ACS endpoint', () => {
		const xml = generateSpMetadataXml();
		expect(xml).toContain('EntityDescriptor');
		expect(xml).toContain('SPSSODescriptor');
		expect(xml).toContain('AssertionConsumerService');
		expect(xml).toContain(samlAcsUrl());
		expect(xml).toContain(SAML_NAMEID_URN.emailAddress!);
	});

	it('builds an AuthnRequest URL pointing at the IdP SSO endpoint', async () => {
		const saml = buildSamlInstance(SAML_CONFIG, redisSamlCache());
		const authUrl = await saml.getAuthorizeUrlAsync('relay-token', undefined, {});
		const u = new URL(authUrl);
		expect(`${u.protocol}//${u.host}${u.pathname}`).toBe('https://idp.example.com/sso');
		expect(u.searchParams.get('SAMLRequest')).toBeTruthy();
		expect(u.searchParams.get('RelayState')).toBe('relay-token');
	});
});
