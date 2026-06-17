/**
 * A3-L-1: detect whether an SSO assertion actually proves the IdP performed
 * multi-factor authentication.
 *
 * The team-enforced-MFA gate (`isMfaGateBlocking`) exempts `authMethod === 'sso'`
 * because MFA is delegated to the IdP. But "logged in via SSO" did NOT mean "the
 * IdP did MFA" — a single-factor IdP login was treated as satisfying enforce-MFA.
 * These helpers inspect the OIDC `amr`/`acr` claims and the SAML
 * `AuthnContextClassRef` so the callbacks can record `'sso'` (MFA-verified) vs
 * `'sso_no_mfa'` (no signal). Only the former is gate-exempt; the latter falls
 * through to the local-factor check.
 *
 * Detection is necessarily conservative: when the IdP sends no MFA signal we
 * treat the login as single-factor. Operators who enforce MFA must configure
 * their IdP to assert it (standard `amr: ['mfa']` / an MFA AuthnContext), else
 * their SSO users will be asked to enrol a local factor.
 */

/** RFC 8176 possession/biometric factor tokens (a second factor beyond a password). */
const SECOND_FACTOR_AMR = new Set([
	'otp',
	'hwk',
	'sms',
	'swk',
	'pop',
	'fpt',
	'face',
	'iris',
	'retina',
	'vbm',
	'sc',
	'mca',
	'tel',
]);

/**
 * True iff the OIDC ID-token claims indicate multi-factor authentication:
 * an explicit `amr: ['mfa']`, or a recognised second factor alongside ≥1 other
 * method.
 */
export function oidcClaimsIndicateMfa(claims: Record<string, unknown>): boolean {
	const amr = claims.amr;
	if (!Array.isArray(amr)) return false;
	const methods = amr.map((v) => String(v).toLowerCase());
	if (methods.includes('mfa')) return true;
	return methods.length >= 2 && methods.some((m) => SECOND_FACTOR_AMR.has(m));
}

/** AuthnContextClassRef values that imply multi-factor (lowercased for compare). */
const MFA_AUTHN_CONTEXTS = new Set(
	[
		'urn:oasis:names:tc:SAML:2.0:ac:classes:MobileTwoFactorContract',
		'urn:oasis:names:tc:SAML:2.0:ac:classes:MobileTwoFactorUnregistered',
		'urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken',
		'urn:oasis:names:tc:SAML:2.0:ac:classes:SmartcardPKI',
		'urn:oasis:names:tc:SAML:2.0:ac:classes:Smartcard',
		'urn:oasis:names:tc:SAML:2.0:ac:classes:X509',
		// Azure AD signals MFA via this non-standard but ubiquitous class.
		'http://schemas.microsoft.com/claims/multipleauthn',
	].map((s) => s.toLowerCase())
);

/** True iff the SAML AuthnContextClassRef implies multi-factor authentication. */
export function samlAuthnContextIndicatesMfa(classRef: string | null | undefined): boolean {
	if (!classRef) return false;
	return MFA_AUTHN_CONTEXTS.has(classRef.trim().toLowerCase());
}

/** Pulls the first `AuthnContextClassRef` value out of a raw SAML assertion XML. */
export function extractSamlAuthnContextClassRef(assertionXml: string | undefined): string | null {
	if (!assertionXml) return null;
	const m = /AuthnContextClassRef[^>]*>\s*([^<\s][^<]*?)\s*</i.exec(assertionXml);
	return m ? m[1]!.trim() : null;
}
