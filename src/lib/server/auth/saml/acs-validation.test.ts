import { describe, it, expect } from 'vitest';
import { SignedXml } from 'xml-crypto';
import type { CacheProvider } from '@node-saml/node-saml';
import { buildSamlInstance } from './sp';
import type { SamlProviderConfig } from '#lib/server/services/identity-providers.ts';

/**
 * End-to-end validation of the SAML SP against a REAL signed assertion (E2.2).
 *
 * A throwaway IdP key pair (generated offline, embedded base64) signs an
 * assertion with xml-crypto — the very library node-saml verifies with — so a
 * valid assertion must pass and every tampered/expired/mismatched variant must
 * be rejected. This is the threat-model verification from the design doc
 * (signature, audience, lifetime, replay).
 */

// Throwaway test IdP key pair (NOT a secret — for tests only).
const IDP_KEY_B64 =
	'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1JSUV2Z0lCQURBTkJna3Foa2lHOXcwQkFRRUZBQVNDQktnd2dnU2tBZ0VBQW9JQkFRQzBJb21McjFJeGplR0YKUnV2OGlZL3FNelcvVGJUYjNJZE9LbG9JU2FraE55TjFRZFlHS3M2amZhaytYN0x1MS9vZ0pabEt5YWQxYUIweQovM09tbk9TajRFVEV1dWxxWEtYNDlGaWlFVEhWRFA5NGVwNk5NUnRBMWhyYTZ5V0pnQkVTbEV2T1pZOW8zMy9YCjI3SEtvNlpGQ2ZUQmFaS1BRTjFybUJvM3dXSzZ3TnpCaE12RnN1SlNyZHBNM01WeVBqWFBTeURMaU8vdnJIeXgKclZXbllJZWo1eGVRUG5vRjEwT0Vtem40M2xHMmZ6RTN3MGRrZHgwOThYa2xvaDNCVTM2MkRJekdOam9JcjY5NApxZFZkLzRRMTV1WXhLdHZUTnpnc2xlU1BxR2xBa3dHM0Zqd1lqQTR5VnJGS2w3RnlYaHRnOThmOVd6NnFsOFR3CnVOQ3hndzlqQWdNQkFBRUNnZ0VBRDRHWG1JUW5qYWQ2ZmRnTWtXa2dEOWVIcldlWmhZR1d6aVk4S05GNmN5Y0YKY044UmR1ZHhjVVpzYnJlYk5nODJjMVQ1UEtSZU8yK1NiK1RvaGpPa1JPMFZ6bCtPbno3SmRNUkg2dStTL0JXSgoya3VuNFZ5VVRZRUF2ODZWSlNCMmw4UlhRRFdpNGpLM0ZSUk8yalE3S0Y5Q2gvRzRFWWZTWjZRb3dacnVqa2ZOCjJVcllNdkZTS3lLWW5QZjF1MnRsd2ZmUWVSVVdwL29KZUZoT01DdEdFYUFoWDdMUGsraG53M3E1S1dWaHQrK04KaHh4U1VyZXdNSTVRczUxZ245VklpU3pLenRQRGhCT24wZGhnOTJLeTBHNGJod0g5UGZOdnlMVUw1VUdhS3N1bApmV1k5OHJmcXQ5Sml5WGdZcHY3M29rRHR6T0lkMnJVd3JRRjd6MXJONFFLQmdRRGZPT3FxOWRXWmllL1RaWDc4CjNtSzlWTzd5N0xJR0M4dFJRMFpGMGI4NUtTRk9sYmZDU0FHeVBvSmxtZVQ4ZzZIaTZhZHZhQzBGbk1ocWpOMzAKejBzN3FKWkxmUmE1ZmRoQlBmWmZ3L2s1Z1RxdTczTXNlMDM5VFo5dUszcERmZmUxSHpNNi93cXFaM0g4L09FOQoxdE02U09uMWFtWWVmbU9CWGVzalNwRmVvUUtCZ1FET2xlODJXbjVIeWE3bm9xa2xzdDRHeEV6ZDVYd09XVElVCnYyUExDdWZWKzUxSkJUb2hQRWZqdXhyUjNxcHFUc2hHVzBaMDVwNzBFSlg1cUhEVng5dU1QOHMvc1NZY21zTHMKcHdKaFdlQVRFUVUvMmNGNXFmZ1VvaW4yT3VpNC9tYU9sL0c4Z3pnNGZia3Vqdmk0ZkxtMEYzWVRlUjVYUHpGZApjK1RPU1N2RGd3S0JnUUNrTm1iTUpkVmhBa3hmbzRicjExMmtFdHRGOGtKMG1EQ1dNM3Q2MlhablFvNnlGUW45CjdxTHcwWE56OHVhMXJOQm04YVN2SEdBaWhOZ2JLazRPVG9EMS9tdXlWTzltdmVGYy9ZeEZueEcwOEJDUHFLOTkKeGFmMTlDaVpEM3IrTTZrS29VMDYxV3l2TnpKdi9raGxDYWlTZEJsSTVXRUNoZEFGMTJXbnJLK01nUUtCZ0Q2TQprU0F3NkJsT1RJSGY4enp4MmwzTUk4WHZ6TTcvWExXQmVYS3B1NlpEaDh6ckl6MmE1ZDFpOG16bThVdzh6RkRaCkpBMFRJcitkSWZ1MGIyMmJGTE56UVZQb2pEU08rMFB5RVR0dW5mVEg2NEg0cWFidnVxaHNyUzNiaWtrdzVkWjQKMVAyUjhYelJQRGVIbkhFbmVvYTNyODJYbDRNdEpBSTZxK1YxckNXSEFvR0JBSU9jOHVldUc5YmZTc0JtTy9JcgphZk1STjUwUXdoaDEzM0RzUWZVTmRrcGtKV1R0TzlncXRObzdKWWJqWTdoTU92S3BKbGlBY05TSHZSRnVCRDZxCldZakhMbHpuN2YwUGg2MTgvU09MNThEVzZhSU9vak1FaTB6bndza3JWRHRVa3p6VFM4N2VIMVhiRFVGZkxKajUKRW1hWmdwWW81SUxuMi9tQnBERVEyQkdyCi0tLS0tRU5EIFBSSVZBVEUgS0VZLS0tLS0K';
const IDP_CERT_B64 =
	'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURCekNDQWUrZ0F3SUJBZ0lVRjhTUlBrdjlqMmNjdm9vTUMyK0twOVhPTGt3d0RRWUpLb1pJaHZjTkFRRUwKQlFBd0V6RVJNQThHQTFVRUF3d0lkR1Z6ZEMxcFpIQXdIaGNOTWpZd05UTXhNRGsxTVRRM1doY05Nell3TlRJNApNRGsxTVRRM1dqQVRNUkV3RHdZRFZRUUREQWgwWlhOMExXbGtjRENDQVNJd0RRWUpLb1pJaHZjTkFRRUJCUUFECmdnRVBBRENDQVFvQ2dnRUJBTFFpaVl1dlVqR040WVZHNi95Smorb3pOYjlOdE52Y2gwNHFXZ2hKcVNFM0kzVkIKMWdZcXpxTjlxVDVmc3U3WCtpQWxtVXJKcDNWb0hUTC9jNmFjNUtQZ1JNUzY2V3BjcGZqMFdLSVJNZFVNLzNoNgpubzB4RzBEV0d0cnJKWW1BRVJLVVM4NWxqMmpmZjlmYnNjcWpwa1VKOU1GcGtvOUEzV3VZR2pmQllyckEzTUdFCnk4V3k0bEt0Mmt6Y3hYSStOYzlMSU11STcrK3NmTEd0VmFkZ2g2UG5GNUErZWdYWFE0U2JPZmplVWJaL01UZkQKUjJSM0hUM3hlU1dpSGNGVGZyWU1qTVkyT2dpdnIzaXAxVjMvaERYbTVqRXEyOU0zT0N5VjVJK29hVUNUQWJjVwpQQmlNRGpKV3NVcVhzWEplRzJEM3gvMWJQcXFYeFBDNDBMR0REMk1DQXdFQUFhTlRNRkV3SFFZRFZSME9CQllFCkZGdUFpQTR4Z2E1bHIzNWd3RThpOHlJSlNZdGtNQjhHQTFVZEl3UVlNQmFBRkZ1QWlBNHhnYTVscjM1Z3dFOGkKOHlJSlNZdGtNQThHQTFVZEV3RUIvd1FGTUFNQkFmOHdEUVlKS29aSWh2Y05BUUVMQlFBRGdnRUJBSVN3NlkvegpMU1BUYm5ycWFvRkZvQUV6NGs4M05UYlRiR1dOM0xLc2RzRXJSenJ1Q2ZoWEg2TmFyZHExUzJWR0VqV0poWjZxCkw2ZFFJT0NPUzRtSDJSYW5kNnM5T3p4TW16aWsvWU1VTnFRYi9nUXRCaHpyVlRmTjNnLzNVSnRFVzZzeUhpWXgKMDZRN0NlR3orcmNUYStpYU40UC9xNzFPVDRJTVI2VzlqRVQ2dE1aRmI1ZUxDM2VhVmtCQ2NpZGdwK2djQXFDeQo2clRqKzR4eXZzYzNrOTRVUWJOOFllYzU2emFoWmlFOGtJVXJxdFA2WHB4aUtZaHdZWlIwSW9GZlVCOTI1NXYrCkppbmIxTEFsUTExMHphdkNMdjJsa3lmVXAwK3dRV3REYjhtZWQxT3FxY2N6TGtucnc3d0J5dnA1VENBekRQMEwKM25CcE1QYTF0N01mNDZBPQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==';

const IDP_KEY = Buffer.from(IDP_KEY_B64, 'base64').toString('utf8');
const IDP_CERT = Buffer.from(IDP_CERT_B64, 'base64').toString('utf8');

const IDP_ENTITY = 'https://idp.example.com/entity';
const SP_ENTITY = 'http://localhost:5173/auth/saml/metadata';
const ACS = 'http://localhost:5173/auth/saml/acs';
const REQUEST_ID = '_req_abc123';

const baseConfig: SamlProviderConfig = {
	idpEntityId: IDP_ENTITY,
	idpSsoUrl: 'https://idp.example.com/sso',
	idpCertPem: IDP_CERT,
	spEntityId: SP_ENTITY,
	nameIdFormat: 'emailAddress',
};

function iso(offsetMs: number): string {
	// Fixed epoch base keeps the fixture deterministic; node-saml compares to the
	// real clock so we offset from "now" via a large window instead.
	return new Date(Date.now() + offsetMs).toISOString();
}

interface ResponseOpts {
	email?: string;
	audience?: string;
	notBefore?: string;
	notOnOrAfter?: string;
	inResponseTo?: string;
}

function buildSignedResponse(opts: ResponseOpts = {}): string {
	const email = opts.email ?? 'user@corp.com';
	const audience = opts.audience ?? SP_ENTITY;
	const notBefore = opts.notBefore ?? iso(-60_000);
	const notOnOrAfter = opts.notOnOrAfter ?? iso(300_000);
	const inResponseTo = opts.inResponseTo ?? REQUEST_ID;
	const issueInstant = iso(0);

	const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assert1" Version="2.0" IssueInstant="${issueInstant}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" Recipient="${ACS}" NotOnOrAfter="${notOnOrAfter}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}"><saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${issueInstant}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement></saml:Assertion>`;

	const sig = new SignedXml({
		privateKey: IDP_KEY,
		publicCert: IDP_CERT,
		signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
		canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
	});
	sig.addReference({
		xpath: "//*[local-name(.)='Assertion']",
		transforms: [
			'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
			'http://www.w3.org/2001/10/xml-exc-c14n#',
		],
		digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
	});
	sig.computeSignature(assertion, {
		prefix: 'ds',
		location: { reference: "//*[local-name(.)='Issuer']", action: 'after' },
	});
	const signedAssertion = sig.getSignedXml();

	const response = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp1" Version="2.0" IssueInstant="${issueInstant}" Destination="${ACS}" InResponseTo="${inResponseTo}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signedAssertion}</samlp:Response>`;
	return Buffer.from(response, 'utf8').toString('base64');
}

/** Fresh in-memory cache seeded with the request id for InResponseTo checks. */
function seededCache(requestId = REQUEST_ID): CacheProvider {
	const store = new Map<string, string>();
	store.set(requestId, new Date().toISOString());
	return {
		async saveAsync(key, value) {
			store.set(key, value);
			return { value, createdAt: Date.now() };
		},
		async getAsync(key) {
			return store.get(key) ?? null;
		},
		async removeAsync(key) {
			if (key) store.delete(key);
			return key;
		},
	};
}

describe('SAML ACS assertion validation (E2.2 stage c)', () => {
	it('accepts a correctly-signed assertion and returns the email', async () => {
		const saml = buildSamlInstance(baseConfig, seededCache());
		const { profile } = await saml.validatePostResponseAsync({
			SAMLResponse: buildSignedResponse(),
		});
		expect(profile?.nameID).toBe('user@corp.com');
	});

	it('rejects post-signing tampering of the signed assertion (email swap)', async () => {
		// Attacker rewrites the NameID inside the SIGNED assertion after signing →
		// the digest no longer matches → node-saml must reject it.
		const xml = Buffer.from(buildSignedResponse(), 'base64').toString('utf8');
		const tampered = xml.replace('user@corp.com', 'attacker@evil.com');
		expect(tampered).not.toBe(xml);
		const saml = buildSamlInstance(baseConfig, seededCache());
		await expect(
			saml.validatePostResponseAsync({
				SAMLResponse: Buffer.from(tampered, 'utf8').toString('base64'),
			})
		).rejects.toThrow();
	});

	it('rejects an audience mismatch', async () => {
		const resp = buildSignedResponse({ audience: 'https://evil.example/sp' });
		const saml = buildSamlInstance(baseConfig, seededCache());
		await expect(saml.validatePostResponseAsync({ SAMLResponse: resp })).rejects.toThrow();
	});

	it('rejects an expired assertion', async () => {
		const resp = buildSignedResponse({ notOnOrAfter: iso(-60_000), notBefore: iso(-120_000) });
		const saml = buildSamlInstance(baseConfig, seededCache());
		await expect(saml.validatePostResponseAsync({ SAMLResponse: resp })).rejects.toThrow();
	});

	it('rejects a replayed assertion (InResponseTo consumed once)', async () => {
		const cache = seededCache();
		const saml = buildSamlInstance(baseConfig, cache);
		const resp = buildSignedResponse();
		await saml.validatePostResponseAsync({ SAMLResponse: resp });
		// Second use: the request id was removed from the cache → rejected.
		await expect(saml.validatePostResponseAsync({ SAMLResponse: resp })).rejects.toThrow();
	});

	it('rejects an unknown InResponseTo (no matching request)', async () => {
		const saml = buildSamlInstance(baseConfig, seededCache('_different_req'));
		await expect(
			saml.validatePostResponseAsync({ SAMLResponse: buildSignedResponse() })
		).rejects.toThrow();
	});

	it('rejects an XML-signature-wrapping attempt (forged 2nd assertion)', async () => {
		// XSW: keep the legit signed assertion but inject a second, attacker-
		// controlled assertion. node-saml must not honour the forged one.
		const xml = Buffer.from(buildSignedResponse(), 'base64').toString('utf8');
		const forged =
			'<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_forged" Version="2.0" IssueInstant="' +
			iso(0) +
			'"><saml:Issuer>' +
			IDP_ENTITY +
			'</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">attacker@evil.com</saml:NameID></saml:Subject></saml:Assertion>';
		const wrapped = xml.replace('</samlp:Response>', forged + '</samlp:Response>');
		const saml = buildSamlInstance(baseConfig, seededCache());
		await expect(
			saml.validatePostResponseAsync({
				SAMLResponse: Buffer.from(wrapped, 'utf8').toString('base64'),
			})
		).rejects.toThrow();
	});
});
