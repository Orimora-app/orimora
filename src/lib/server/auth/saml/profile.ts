import { z } from 'zod';
import type { Profile } from '@node-saml/node-saml';

const emailSchema = z.string().email();

function validEmail(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const parsed = emailSchema.safeParse(value.trim());
	return parsed.success ? parsed.data.toLowerCase() : null;
}

/**
 * Extracts the user's email from a validated SAML profile (E2.2).
 *
 * Precedence: an explicitly-configured `emailAttribute`, then the common
 * `email` / `mail` attributes, then the NameID when it is an email-format
 * identifier. Returns null when no valid address is present — the caller then
 * rejects the login (we never invent or guess an address).
 *
 * The profile is already signature-validated by node-saml; this is pure data
 * shaping, so it does no XML parsing of its own (no XSW surface).
 */
export function extractSamlEmail(profile: Profile, emailAttribute?: string): string | null {
	if (emailAttribute) {
		const fromAttr = validEmail(profile[emailAttribute]);
		if (fromAttr) return fromAttr;
	}
	const fromEmail = validEmail(profile.email);
	if (fromEmail) return fromEmail;
	const fromMail = validEmail(profile.mail);
	if (fromMail) return fromMail;

	const format = profile.nameIDFormat ?? '';
	if (format.endsWith('emailAddress')) {
		const fromNameId = validEmail(profile.nameID);
		if (fromNameId) return fromNameId;
	}
	// Last resort: a NameID that simply *is* an email address.
	return validEmail(profile.nameID);
}

/** Best-effort display name from common SAML attributes. */
export function extractSamlName(profile: Profile): string | undefined {
	for (const key of ['displayName', 'name', 'cn', 'givenName']) {
		const v = profile[key];
		if (typeof v === 'string' && v.trim()) return v.trim();
	}
	return undefined;
}
