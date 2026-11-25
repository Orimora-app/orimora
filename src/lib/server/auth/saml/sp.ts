import {
	generateServiceProviderMetadata,
	SAML,
	ValidateInResponseTo,
	type CacheProvider,
} from '@node-saml/node-saml';
import { config } from '#lib/server/config.ts';
import { appBaseUrl } from '#lib/server/auth/oauth-helpers.ts';
import type { SamlProviderConfig } from '#lib/server/services/identity-providers.ts';

/**
 * SAML Service-Provider helpers (E2.2).
 *
 * The SP identity (entityID, ACS URL, signing key) is instance-wide — one key
 * pair from env signs AuthnRequests and is published in the metadata. Per-team
 * IdP details live in `identity_providers` and are passed in per request by the
 * login/ACS routes (stages b/c).
 */

/** NameID format short-name → URN. */
export const SAML_NAMEID_URN: Record<string, string> = {
	emailAddress: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
	persistent: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
	unspecified: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
};

/** The Assertion Consumer Service URL — one fixed endpoint for all teams. */
export function samlAcsUrl(): string {
	return `${appBaseUrl()}/auth/saml/acs`;
}

/** The instance-wide SP entityID (also the metadata URL). */
export function samlSpEntityId(): string {
	return `${appBaseUrl()}/auth/saml/metadata`;
}

/** True once an SP signing key pair is configured (required to sign AuthnRequests). */
export function hasSamlSpKey(): boolean {
	return config.samlSpPrivateKey.length > 0 && config.samlSpCert.length > 0;
}

/**
 * Builds a node-saml `SAML` instance for a team's provider. The trust anchor is
 * the provider's `idpCertPem`; assertions must be signed and the Response
 * `Issuer` must equal `idpEntityId`. Pass the Redis cache so `InResponseTo` is
 * validated across the login → ACS round trip; without it (e.g. metadata only)
 * `InResponseTo` validation is disabled.
 */
export function buildSamlInstance(p: SamlProviderConfig, cache?: CacheProvider): SAML {
	const spEntityId = p.spEntityId || samlSpEntityId();
	const identifierFormat =
		SAML_NAMEID_URN[p.nameIdFormat ?? 'emailAddress'] ?? SAML_NAMEID_URN.emailAddress!;
	return new SAML({
		idpCert: p.idpCertPem,
		issuer: spEntityId,
		callbackUrl: samlAcsUrl(),
		entryPoint: p.idpSsoUrl,
		idpIssuer: p.idpEntityId,
		audience: spEntityId,
		wantAssertionsSigned: p.wantAssertionsSigned ?? true,
		// Many IdPs sign only the assertion, not the response envelope; requiring
		// the assertion signature is the security baseline.
		wantAuthnResponseSigned: false,
		acceptedClockSkewMs: p.clockSkewMs ?? 30_000,
		identifierFormat,
		privateKey: config.samlSpPrivateKey || undefined,
		signMetadata: false,
		validateInResponseTo: cache ? ValidateInResponseTo.always : ValidateInResponseTo.never,
		...(cache ? { cacheProvider: cache } : {}),
	});
}

/**
 * Generates the SP metadata XML advertised to IdP administrators: our entityID,
 * the ACS (HTTP-POST) URL, the requested NameID format and — when configured —
 * the SP signing certificate.
 */
export function generateSpMetadataXml(): string {
	return generateServiceProviderMetadata({
		issuer: samlSpEntityId(),
		callbackUrl: samlAcsUrl(),
		publicCerts: config.samlSpCert || null,
		wantAssertionsSigned: true,
		identifierFormat: SAML_NAMEID_URN.emailAddress ?? null,
	});
}
