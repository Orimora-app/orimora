import { DomainError } from '$lib/server/errors';
import { IDENTITY_PROVIDER_TYPES } from '$lib/server/db/schema';
import { assertSafeOutboundUrl, SsrfError } from '$lib/server/utils/ssrf';
import { isSharedTenantIssuer, SHARED_TENANT_ISSUER_MESSAGE } from '$lib/server/utils/oidc-issuer';
import type {
	IdentityProviderInput,
	OidcProviderConfig,
	SamlProviderConfig,
} from './identity-providers';

/** A business-rule violation configuring an identity provider (M-1: domain → 400). */
export class IdentityProviderError extends DomainError {}

export function validateIdentityProviderInput(input: IdentityProviderInput): void {
	if (!IDENTITY_PROVIDER_TYPES.includes(input.type)) {
		throw new IdentityProviderError(`unsupported provider type: ${input.type}`);
	}
	if (!input.displayName?.trim()) {
		throw new IdentityProviderError('displayName is required');
	}
	if (input.type === 'oidc') {
		const c = input.config as Partial<OidcProviderConfig>;
		if (!c.issuer || !c.clientId || !c.clientSecret) {
			throw new IdentityProviderError(
				'OIDC config requires issuer, clientId and clientSecret'
			);
		}
		if (isSharedTenantIssuer(c.issuer)) {
			throw new IdentityProviderError(SHARED_TENANT_ISSUER_MESSAGE);
		}
	}
	if (input.type === 'saml') {
		const c = input.config as Partial<SamlProviderConfig>;
		if (!c.idpEntityId || !c.idpSsoUrl || !c.idpCertPem) {
			throw new IdentityProviderError(
				'SAML config requires idpEntityId, idpSsoUrl and idpCertPem'
			);
		}
		// A3-L-8: assertion signing is a hard SAML security invariant — never let a
		// config persist it as `false`. The UI never sets it, but enforcing it here
		// means the "never silently false" guarantee does not rely on UI omission.
		if (c.wantAssertionsSigned === false) {
			throw new IdentityProviderError('SAML wantAssertionsSigned cannot be disabled');
		}
	}
}

/**
 * A3-M-28: SSRF-validate the OIDC issuer URL at write time. The issuer drives
 * the discovery fetch AND the (issuer-supplied) token_endpoint that arctic POSTs
 * the client secret to. Rejecting an obviously-internal issuer (private literal
 * IP, cloud-metadata host, plaintext-http, embedded credentials) up front stops
 * a misconfiguration from ever being saved — symmetric with how webhook URLs are
 * gated on create/update.
 *
 * We `skipDnsCheck` here: write time should not depend on the issuer host being
 * resolvable right now (transient DNS / not-yet-provisioned issuers are valid to
 * save), and the AUTHORITATIVE DNS-resolve + private-IP check runs at runtime —
 * `getOidcDiscovery` (discovery fetch) and the callback's token_endpoint guard
 * both go through the full async SSRF check before any secret leaves the host.
 */
export async function assertOidcIssuerSafe(
	input: IdentityProviderInput | { config: unknown }
): Promise<void> {
	const c = input.config as Partial<OidcProviderConfig>;
	if (!c?.issuer) return;
	try {
		await assertSafeOutboundUrl(c.issuer, {
			requireHttps: true,
			denyCredentials: true,
			skipDnsCheck: true,
		});
	} catch (err) {
		if (err instanceof SsrfError) {
			throw new IdentityProviderError(
				`OIDC issuer URL is not allowed (${err.code}): must be a public HTTPS endpoint`
			);
		}
		throw err;
	}
}
