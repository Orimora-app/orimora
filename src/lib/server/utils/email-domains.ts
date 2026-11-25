/** Lower-cases + parses a CSV domain list; returns null for empty input. */
export function parseCsvDomains(csv: string | null | undefined): string[] | null {
	if (!csv) return null;
	const list = csv
		.split(',')
		.map((d) => d.trim().toLowerCase())
		.filter(Boolean);
	return list.length > 0 ? list : null;
}

/** Extracts the lower-cased domain part of an email, or null if malformed. */
export function emailDomain(email: string): string | null {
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
 *
 * For a sign-in through a team's provider use {@link ssoDomainAllowed}: there an
 * empty list must not mean "everyone".
 */
export function emailDomainAllowed(email: string, allowedDomains: string[] | null): boolean {
	if (!allowedDomains || allowedDomains.length === 0) return true;
	return ssoDomainAllowed(email, allowedDomains);
}

/**
 * Whether an address may sign in through a team's own identity provider.
 * Fail-closed: without a list nobody may. The list is what keeps a team's
 * provider from vouching for addresses outside the team's own domains.
 */
export function ssoDomainAllowed(email: string, allowedDomains: string[] | null): boolean {
	if (!allowedDomains || allowedDomains.length === 0) return false;
	const domain = emailDomain(email);
	if (!domain) return false;
	return allowedDomains.some((d) => d.toLowerCase() === domain);
}
