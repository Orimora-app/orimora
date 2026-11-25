import { AccessDeniedError, type ServiceActor } from './access-control';
import { DomainError } from '#lib/server/errors.ts';
import { eq, ne } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	IDENTITY_PROVIDER_TYPES,
	identityProviders,
	PROVISIONABLE_GROUPS,
	teams,
} from '#lib/server/db/schema/index.ts';
import { parseCsvDomains } from '#lib/server/utils/email-domains.ts';
import { assertSafeOutboundUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import {
	isSharedTenantIssuer,
	SHARED_TENANT_ISSUER_MESSAGE,
} from '#lib/server/utils/oidc-issuer.ts';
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
	if (input.defaultGroup !== undefined) validateDefaultGroup(input.defaultGroup);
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

/** The group new accounts start in must be one a first sign-in may grant. */
export function validateDefaultGroup(group: unknown): void {
	if (!(PROVISIONABLE_GROUPS as readonly unknown[]).includes(group)) {
		throw new IdentityProviderError(
			`defaultGroup must be one of ${PROVISIONABLE_GROUPS.join(', ')}`
		);
	}
}

/**
 * An enabled provider needs a list of email domains it may vouch for: its own,
 * or the team's. Without one, the team's provider could sign in any address,
 * including one that belongs to an account outside the team.
 */
export async function assertEnabledProviderHasDomains(
	db: DbOrTx,
	teamId: string,
	providerDomains: string[] | null
): Promise<void> {
	if (providerDomains && providerDomains.length > 0) return;
	const [team] = await db
		.select({ allowedDomains: teams.allowedDomains })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	if (parseCsvDomains(team?.allowedDomains)) return;
	throw new IdentityProviderError(
		'An enabled provider needs allowed email domains: set them on the provider or on the team.'
	);
}

/**
 * A3-H-2 (interim): refuse to let a team claim an SSO-routing email domain that
 * another team already claims (via its provider- or team-level allowed-domains).
 * Prevents one team from squatting another org's login domain. This is the
 * conflict guard only; full domain-OWNERSHIP proof (DNS-TXT challenge or a
 * verification email recorded as `verifiedAt` per domain) is tracked as a
 * follow-up feature — see `internal/domain-ownership-followup.md`.
 */
export async function assertNoCrossTeamDomainConflict(
	db: DbOrTx,
	teamId: string,
	domains: string[] | null | undefined
): Promise<void> {
	const wanted = (domains ?? []).map((d) => d.toLowerCase().trim()).filter(Boolean);
	if (wanted.length === 0) return;

	const otherProviders = await db
		.select({ domains: identityProviders.allowedDomains })
		.from(identityProviders)
		.where(ne(identityProviders.teamId, teamId));
	const otherTeams = await db
		.select({ domains: teams.allowedDomains })
		.from(teams)
		.where(ne(teams.id, teamId));

	const claimed = new Set<string>();
	for (const r of otherProviders) {
		for (const d of r.domains ?? []) claimed.add(d.toLowerCase());
	}
	for (const r of otherTeams) {
		for (const d of parseCsvDomains(r.domains) ?? []) claimed.add(d.toLowerCase());
	}

	const clash = wanted.find((w) => claimed.has(w));
	if (clash) {
		throw new IdentityProviderError(
			`Domain "${clash}" is already claimed by another team and cannot be used for SSO here.`
		);
	}
}

/** Provider settings are a team-wide security setting: `settings.team_edit` or system admin. */
export function requireAdmin(actor: ServiceActor): void {
	if (!actor.isSystemAdmin && !actor.capabilities.has('settings.team_edit')) {
		throw new AccessDeniedError(
			'NO_CAPABILITY',
			{ kind: 'identity_provider', id: 'config' },
			{ capability: 'settings.team_edit' }
		);
	}
}
