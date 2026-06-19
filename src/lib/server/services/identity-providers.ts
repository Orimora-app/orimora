import { and, eq, ne, asc } from 'drizzle-orm';
import type { DbOrTx as Db } from '$lib/server/db';
import {
	identityProviders,
	teams,
	IDENTITY_PROVIDER_TYPES,
	type IdentityProvider,
	type IdentityProviderType,
} from '$lib/server/db/schema';
import { encrypt, decrypt } from '$lib/server/crypto';
import { config } from '$lib/server/config';
import { assertSafeOutboundUrl, SsrfError } from '$lib/server/utils/ssrf';
import { AccessDeniedError, type ServiceActor } from './access-control';
import { DomainError } from '$lib/server/errors';

/**
 * Per-team identity-provider configuration service (E2.1).
 *
 * The provider config (which holds a client secret) is encrypted at rest with
 * `identityEncryptionKey`. The admin UI only ever sees metadata + a redacted
 * config; the decrypted config is exposed solely to the auth flow via
 * `getEnabledProvider`. All mutations require `settings.team_edit` (or system
 * admin) — the SSO config is a security-critical, team-wide setting, gated like
 * the other admin-settings surfaces.
 */

export interface OidcProviderConfig {
	issuer: string;
	clientId: string;
	clientSecret: string;
	scope?: string;
}

/** SAML 2.0 Service-Provider config (E2.2). Stored AES-256-GCM-encrypted. */
export interface SamlProviderConfig {
	/** IdP entityID — the Issuer we must see in the SAML Response. */
	idpEntityId: string;
	/** IdP SSO endpoint (HTTP-Redirect binding) we send the AuthnRequest to. */
	idpSsoUrl: string;
	/** Optional IdP SLO endpoint (reserved for future Single Logout). */
	idpSloUrl?: string;
	/** IdP signing certificate(s), PEM — the signature trust anchor. */
	idpCertPem: string;
	/** Our SP entityID. Defaults to `${APP_URL}/auth/saml/metadata` when empty. */
	spEntityId?: string;
	/** NameID format requested + expected. */
	nameIdFormat?: 'emailAddress' | 'persistent' | 'unspecified';
	/** Attribute name carrying the email when the NameID is not the address. */
	emailAttribute?: string;
	/** Require the assertion to be signed (default true; never silently false). */
	wantAssertionsSigned?: boolean;
	/** Allowed clock skew for assertion lifetime checks (ms, default 30000). */
	clockSkewMs?: number;
}

export type IdentityProviderConfig = OidcProviderConfig | SamlProviderConfig;

export interface IdentityProviderInput {
	type: IdentityProviderType;
	displayName: string;
	config: IdentityProviderConfig;
	enabled?: boolean;
	allowedDomains?: string[] | null;
}

/** Metadata-only view (no secrets) for the admin list. */
export interface IdentityProviderSummary {
	id: string;
	type: IdentityProviderType;
	displayName: string;
	enabled: boolean;
	allowedDomains: string[] | null;
	createdAt: Date;
	updatedAt: Date;
}

/** A business-rule violation configuring an identity provider (M-1: domain → 400). */
export class IdentityProviderError extends DomainError {}

function requireAdmin(actor: ServiceActor): void {
	if (!actor.isSystemAdmin && !actor.capabilities.has('settings.team_edit')) {
		throw new AccessDeniedError(
			'NO_CAPABILITY',
			{ kind: 'identity_provider', id: 'config' },
			{ capability: 'settings.team_edit' }
		);
	}
}

/** Encrypt + decrypt the JSON config with the identity key. */
function encryptConfig(cfg: IdentityProviderConfig): string {
	return encrypt(JSON.stringify(cfg), config.identityEncryptionKey);
}
function decryptConfig(ciphertext: string): IdentityProviderConfig {
	return JSON.parse(decrypt(ciphertext, config.identityEncryptionKey)) as IdentityProviderConfig;
}

function validate(input: IdentityProviderInput): void {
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
async function assertOidcIssuerSafe(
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

function toSummary(row: IdentityProvider): IdentityProviderSummary {
	return {
		id: row.id,
		type: row.type as IdentityProviderType,
		displayName: row.displayName,
		enabled: row.enabled,
		allowedDomains: row.allowedDomains ?? null,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/** List a team's configured providers (metadata only — no secrets). */
export async function listIdentityProviders(
	db: Db,
	teamId: string
): Promise<IdentityProviderSummary[]> {
	const rows = await db
		.select()
		.from(identityProviders)
		.where(eq(identityProviders.teamId, teamId))
		.orderBy(asc(identityProviders.displayName));
	return rows.map(toSummary);
}

/** Create a provider. Admin only. */
/**
 * A3-H-2 (interim): refuse to let a team claim an SSO-routing email domain that
 * another team already claims (via its provider- or team-level allowed-domains).
 * Prevents one team from squatting another org's login domain. This is the
 * conflict guard only; full domain-OWNERSHIP proof (DNS-TXT challenge or a
 * verification email recorded as `verifiedAt` per domain) is tracked as a
 * follow-up feature — see `internal/domain-ownership-followup.md`.
 */
async function assertNoCrossTeamDomainConflict(
	db: Db,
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

export async function createIdentityProvider(
	db: Db,
	actor: ServiceActor,
	input: IdentityProviderInput
): Promise<IdentityProviderSummary> {
	requireAdmin(actor);
	validate(input);
	if (input.type === 'oidc') await assertOidcIssuerSafe(input);
	await assertNoCrossTeamDomainConflict(db, actor.teamId, input.allowedDomains);
	const [row] = await db
		.insert(identityProviders)
		.values({
			teamId: actor.teamId,
			type: input.type,
			displayName: input.displayName.trim(),
			configEncrypted: encryptConfig(input.config),
			enabled: input.enabled ?? false,
			allowedDomains: input.allowedDomains ?? null,
		})
		.returning();
	return toSummary(row!);
}

/** Update a provider. Admin only. Config is re-encrypted when provided. */
export async function updateIdentityProvider(
	db: Db,
	actor: ServiceActor,
	id: string,
	patch: Partial<IdentityProviderInput>
): Promise<IdentityProviderSummary | null> {
	requireAdmin(actor);
	const set: Record<string, unknown> = { updatedAt: new Date() };
	if (patch.displayName !== undefined) {
		if (!patch.displayName.trim()) throw new IdentityProviderError('displayName is required');
		set.displayName = patch.displayName.trim();
	}
	if (patch.enabled !== undefined) set.enabled = patch.enabled;
	if (patch.allowedDomains !== undefined) {
		await assertNoCrossTeamDomainConflict(db, actor.teamId, patch.allowedDomains);
		set.allowedDomains = patch.allowedDomains;
	}
	if (patch.config !== undefined) {
		// Validate against the stored (or patched) type.
		const type = patch.type ?? (await getType(db, actor.teamId, id));
		validate({ type: type as IdentityProviderType, displayName: 'x', config: patch.config });
		if (type === 'oidc') await assertOidcIssuerSafe({ config: patch.config });
		set.configEncrypted = encryptConfig(patch.config);
	}
	const [row] = await db
		.update(identityProviders)
		.set(set)
		.where(and(eq(identityProviders.id, id), eq(identityProviders.teamId, actor.teamId)))
		.returning();
	return row ? toSummary(row) : null;
}

/** Delete a provider. Admin only. */
export async function deleteIdentityProvider(
	db: Db,
	actor: ServiceActor,
	id: string
): Promise<boolean> {
	requireAdmin(actor);
	const deleted = await db
		.delete(identityProviders)
		.where(and(eq(identityProviders.id, id), eq(identityProviders.teamId, actor.teamId)))
		.returning({ id: identityProviders.id });
	return deleted.length > 0;
}

async function getType(db: Db, teamId: string, id: string): Promise<string> {
	const [row] = await db
		.select({ type: identityProviders.type })
		.from(identityProviders)
		.where(and(eq(identityProviders.id, id), eq(identityProviders.teamId, teamId)))
		.limit(1);
	if (!row) throw new IdentityProviderError('provider not found');
	return row.type;
}

/**
 * Returns the DECRYPTED config of an enabled provider for the auth flow.
 * Internal use only — never expose the result to a client surface.
 */
export async function getEnabledProvider(
	db: Db,
	teamId: string,
	type: IdentityProviderType
): Promise<{ id: string; config: IdentityProviderConfig; allowedDomains: string[] | null } | null> {
	const [row] = await db
		.select()
		.from(identityProviders)
		.where(
			and(
				eq(identityProviders.teamId, teamId),
				eq(identityProviders.type, type),
				eq(identityProviders.enabled, true)
			)
		)
		.limit(1);
	if (!row) return null;
	return {
		id: row.id,
		config: decryptConfig(row.configEncrypted),
		allowedDomains: row.allowedDomains ?? null,
	};
}

/**
 * Returns the DECRYPTED config of a specific enabled provider by id (used by the
 * OIDC callback to re-load the exact provider chosen at init time). Returns null
 * if the provider was deleted or disabled in the meantime. Internal use only.
 */
export async function getEnabledProviderById(
	db: Db,
	id: string,
	type: IdentityProviderType
): Promise<{
	teamId: string;
	config: IdentityProviderConfig;
	allowedDomains: string[] | null;
} | null> {
	const [row] = await db
		.select({
			teamId: identityProviders.teamId,
			configEncrypted: identityProviders.configEncrypted,
			providerDomains: identityProviders.allowedDomains,
			teamDomains: teams.allowedDomains,
		})
		.from(identityProviders)
		.innerJoin(teams, eq(identityProviders.teamId, teams.id))
		.where(
			and(
				eq(identityProviders.id, id),
				eq(identityProviders.type, type),
				eq(identityProviders.enabled, true)
			)
		)
		.limit(1);
	if (!row) return null;
	return {
		teamId: row.teamId,
		config: decryptConfig(row.configEncrypted),
		allowedDomains: row.providerDomains ?? parseCsvDomains(row.teamDomains),
	};
}

// ---------------------------------------------------------------------------
// Login-time provider resolution (Per-Team-OIDC) + domain enforcement (E1.1)
// ---------------------------------------------------------------------------

/** The decrypted OIDC provider an unauthenticated login should be routed to. */
export interface OidcLoginProvider {
	teamId: string;
	providerId: string;
	config: OidcProviderConfig;
	/**
	 * Effective allowed email domains for THIS login: the provider override if
	 * set, otherwise the team's `allowed_domains` (parsed from CSV). null = no
	 * restriction.
	 */
	allowedDomains: string[] | null;
}

/** Lower-cases + parses a CSV domain list; returns null for empty input. */
function parseCsvDomains(csv: string | null | undefined): string[] | null {
	if (!csv) return null;
	const list = csv
		.split(',')
		.map((d) => d.trim().toLowerCase())
		.filter(Boolean);
	return list.length > 0 ? list : null;
}

/** Extracts the lower-cased domain part of an email, or null if malformed. */
function emailDomain(email: string): string | null {
	const at = email.lastIndexOf('@');
	if (at < 0) return null;
	const domain = email
		.slice(at + 1)
		.trim()
		.toLowerCase();
	return domain.length > 0 ? domain : null;
}

/**
 * E1.1 — domain enforcement. Returns true when the email's domain is permitted.
 * A null/empty `allowedDomains` means "no restriction" (open). Case-insensitive.
 */
export function emailDomainAllowed(email: string, allowedDomains: string[] | null): boolean {
	if (!allowedDomains || allowedDomains.length === 0) return true;
	const domain = emailDomain(email);
	if (!domain) return false;
	return allowedDomains.some((d) => d.toLowerCase() === domain);
}

/** Generic resolved provider (config still the encrypted-then-decrypted union). */
interface ResolvedLoginProvider {
	teamId: string;
	providerId: string;
	config: IdentityProviderConfig;
	allowedDomains: string[] | null;
}

/** Resolve an enabled provider of `type` by the team's unique slug. */
async function resolveEnabledBySlug(
	db: Db,
	slug: string,
	type: IdentityProviderType
): Promise<ResolvedLoginProvider | null> {
	const [team] = await db
		.select({ id: teams.id, allowedDomains: teams.allowedDomains })
		.from(teams)
		.where(eq(teams.slug, slug))
		.limit(1);
	if (!team) return null;
	const [row] = await db
		.select()
		.from(identityProviders)
		.where(
			and(
				eq(identityProviders.teamId, team.id),
				eq(identityProviders.type, type),
				eq(identityProviders.enabled, true)
			)
		)
		.limit(1);
	if (!row) return null;
	return {
		teamId: team.id,
		providerId: row.id,
		config: decryptConfig(row.configEncrypted),
		allowedDomains: row.allowedDomains ?? parseCsvDomains(team.allowedDomains),
	};
}

/**
 * Resolve an enabled provider of `type` by matching the email's domain against
 * each provider's allowed domains (provider override, else the team's CSV).
 * Returns the first match; only that provider's config is decrypted.
 */
async function resolveEnabledByEmail(
	db: Db,
	email: string,
	type: IdentityProviderType
): Promise<ResolvedLoginProvider | null> {
	const domain = emailDomain(email);
	if (!domain) return null;
	const rows = await db
		.select({
			id: identityProviders.id,
			teamId: identityProviders.teamId,
			configEncrypted: identityProviders.configEncrypted,
			providerDomains: identityProviders.allowedDomains,
			teamDomains: teams.allowedDomains,
		})
		.from(identityProviders)
		.innerJoin(teams, eq(identityProviders.teamId, teams.id))
		.where(and(eq(identityProviders.type, type), eq(identityProviders.enabled, true)))
		// A3-H-2: deterministic resolution — the earliest-created provider wins if
		// two ever claim the same domain (the cross-team conflict guard now blocks
		// new collisions; this protects any that predate the guard).
		.orderBy(asc(identityProviders.createdAt));
	for (const row of rows) {
		const effective = row.providerDomains ?? parseCsvDomains(row.teamDomains);
		// A provider with NO domain restriction cannot be auto-discovered by email
		// (it would match every address); it is reachable only via its team slug.
		if (effective && effective.includes(domain)) {
			return {
				teamId: row.teamId,
				providerId: row.id,
				config: decryptConfig(row.configEncrypted),
				allowedDomains: effective,
			};
		}
	}
	return null;
}

/** Resolve an enabled OIDC provider by the team's unique slug. */
export async function resolveOidcLoginProviderBySlug(
	db: Db,
	slug: string
): Promise<OidcLoginProvider | null> {
	const r = await resolveEnabledBySlug(db, slug, 'oidc');
	return r ? { ...r, config: r.config as OidcProviderConfig } : null;
}

/** Resolve an enabled OIDC provider by the email's domain (see generic above). */
export async function resolveOidcLoginProviderByEmail(
	db: Db,
	email: string
): Promise<OidcLoginProvider | null> {
	const r = await resolveEnabledByEmail(db, email, 'oidc');
	return r ? { ...r, config: r.config as OidcProviderConfig } : null;
}

/**
 * Login-time resolution with the operator-chosen priority: domain match first
 * (primary), team slug as fallback. Returns null when neither input resolves to
 * an enabled OIDC provider (the caller then falls back to the env provider).
 */
export async function resolveOidcLoginProvider(
	db: Db,
	opts: { email?: string | null; teamSlug?: string | null }
): Promise<OidcLoginProvider | null> {
	if (opts.email) {
		const byEmail = await resolveOidcLoginProviderByEmail(db, opts.email);
		if (byEmail) return byEmail;
	}
	if (opts.teamSlug) {
		const bySlug = await resolveOidcLoginProviderBySlug(db, opts.teamSlug);
		if (bySlug) return bySlug;
	}
	return null;
}

/** The decrypted SAML provider an unauthenticated login should be routed to. */
export interface SamlLoginProvider {
	teamId: string;
	providerId: string;
	config: SamlProviderConfig;
	allowedDomains: string[] | null;
}

/** Resolve an enabled SAML provider by the team's unique slug. */
export async function resolveSamlLoginProviderBySlug(
	db: Db,
	slug: string
): Promise<SamlLoginProvider | null> {
	const r = await resolveEnabledBySlug(db, slug, 'saml');
	return r ? { ...r, config: r.config as SamlProviderConfig } : null;
}

/** Resolve an enabled SAML provider by the email's domain. */
export async function resolveSamlLoginProviderByEmail(
	db: Db,
	email: string
): Promise<SamlLoginProvider | null> {
	const r = await resolveEnabledByEmail(db, email, 'saml');
	return r ? { ...r, config: r.config as SamlProviderConfig } : null;
}

/** SAML login-time resolution: domain match first (primary), slug fallback. */
export async function resolveSamlLoginProvider(
	db: Db,
	opts: { email?: string | null; teamSlug?: string | null }
): Promise<SamlLoginProvider | null> {
	if (opts.email) {
		const byEmail = await resolveSamlLoginProviderByEmail(db, opts.email);
		if (byEmail) return byEmail;
	}
	if (opts.teamSlug) {
		const bySlug = await resolveSamlLoginProviderBySlug(db, opts.teamSlug);
		if (bySlug) return bySlug;
	}
	return null;
}
