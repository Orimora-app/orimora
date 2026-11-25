import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import type { IdentityProviderType } from '#lib/server/db/schema/index.ts';
import type {
	IdentityProviderConfig,
	OidcProviderConfig,
	SamlProviderConfig,
} from './identity-providers';

/** Encrypts the JSON provider config with the identity key (AES-256-GCM). */
export function encryptConfig(cfg: IdentityProviderConfig): string {
	return encrypt(JSON.stringify(cfg), config.identityEncryptionKey);
}

/** Decrypts a stored provider config. Internal use only: it holds the client secret. */
export function decryptConfig(ciphertext: string): IdentityProviderConfig {
	return JSON.parse(decrypt(ciphertext, config.identityEncryptionKey)) as IdentityProviderConfig;
}

/** What the admin UI may see of an OIDC config: everything but the client secret. */
export type RedactedOidcConfig = Omit<OidcProviderConfig, 'clientSecret'>;
/** A SAML config holds no secret; the IdP certificate is public. */
export type RedactedSamlConfig = Pick<
	SamlProviderConfig,
	'idpEntityId' | 'idpSsoUrl' | 'idpCertPem' | 'nameIdFormat' | 'emailAttribute'
>;
export type RedactedProviderConfig = RedactedOidcConfig | RedactedSamlConfig;

/** The config as the edit form shows it. Never contains the OIDC client secret. */
export function redactConfig(
	type: IdentityProviderType,
	cfg: IdentityProviderConfig
): RedactedProviderConfig {
	if (type === 'oidc') {
		const { issuer, clientId, scope } = cfg as OidcProviderConfig;
		return { issuer, clientId, scope };
	}
	const { idpEntityId, idpSsoUrl, idpCertPem, nameIdFormat, emailAttribute } =
		cfg as SamlProviderConfig;
	return { idpEntityId, idpSsoUrl, idpCertPem, nameIdFormat, emailAttribute };
}

/**
 * The stored config with the edited fields applied. An empty OIDC client secret
 * means "keep the stored one": the form never receives it, so it cannot send it
 * back. Fields the form does not know (SAML `spEntityId`, `clockSkewMs`, …)
 * survive untouched.
 */
export function mergeConfig(
	type: IdentityProviderType,
	stored: IdentityProviderConfig,
	edited: RedactedProviderConfig & { clientSecret?: string }
): IdentityProviderConfig {
	if (type === 'oidc') {
		const { clientSecret, ...rest } = edited as RedactedOidcConfig & { clientSecret?: string };
		const kept = stored as OidcProviderConfig;
		return { ...kept, ...rest, clientSecret: clientSecret || kept.clientSecret };
	}
	return { ...(stored as SamlProviderConfig), ...(edited as RedactedSamlConfig) };
}

/**
 * Whether an edit points the provider at a different identity provider: another
 * OIDC issuer, or another SAML entity. A rotated certificate or a new client
 * secret is the same provider.
 *
 * Accounts are linked to the subject a provider reports. Under another provider
 * the same subject is someone else, so the caller must drop the links.
 */
export function trustAnchorChanged(
	type: IdentityProviderType,
	before: IdentityProviderConfig,
	after: IdentityProviderConfig
): boolean {
	const normalise = (value: string) => value.trim().replace(/\/$/, '');
	if (type === 'oidc') {
		return (
			normalise((before as OidcProviderConfig).issuer) !==
			normalise((after as OidcProviderConfig).issuer)
		);
	}
	return (
		(before as SamlProviderConfig).idpEntityId.trim() !==
		(after as SamlProviderConfig).idpEntityId.trim()
	);
}
