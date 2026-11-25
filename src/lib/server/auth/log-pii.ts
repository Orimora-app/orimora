import { createHmac } from 'node:crypto';
import { config } from '#lib/server/config.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';

/**
 * Pseudonymise an email address for structured logs.
 *
 * Closes F-01-016 (P2 Security / GDPR): pre-fix the auth layer logged
 * raw email addresses (`{ email: normalized }`) in five places — magic
 * link create, registration blocked, new user created, invitation
 * created, mail-send error. That makes the log stream itself a
 * personally-identifiable data store, which is GDPR Art. 5(1)(c) data
 * minimisation territory: we don't actually need the plaintext email
 * to debug auth events, we only need
 *
 * 1. a stable correlatable identifier (so multi-event sequences can be
 *    traced — e.g. magic-link-created → magic-link-verified → user-
 *    logged-in), and
 * 2. the email domain (for domain-level analysis like "all magic links
 *    to corporate.example.com are failing — DNS or SPF issue?").
 *
 * Both requirements survive HMAC-SHA-256 over the local-part, keyed by
 * `SESSION_SECRET`. The hash is one-way (operators or log-readers
 * cannot recover the email) and stable per address (same input always
 * produces the same hash, so correlation across log lines works). The
 * domain stays in clear because it is not directly identifying —
 * `@example.com` does not single out an individual.
 *
 * Output format: `{16-hex-chars}@{domain}` (or `{16-hex-chars}` if the
 * input has no `@`). 16 hex chars = 64 bits of correlation entropy,
 * plenty for any realistic log volume and short enough to read.
 *
 * `SESSION_SECRET` is used as the HMAC key for two reasons:
 *
 * - It already exists, is required in production, is rotated as part of
 *   incident response, and is never shipped to the client.
 * - When operators rotate `SESSION_SECRET` (which they should after a
 *   compromise), historical log hashes become uncorrelatable with new
 *   ones. That is the desired behaviour: a stolen log archive cannot
 *   be cross-referenced with newer logs to confirm identities.
 */
export function pseudonymiseEmailForLogs(email: string): string {
	if (!email) return '<empty>';
	const trimmed = normalizeEmail(email);
	const atIdx = trimmed.lastIndexOf('@');
	const localPart = atIdx === -1 ? trimmed : trimmed.slice(0, atIdx);
	const domain = atIdx === -1 ? '' : trimmed.slice(atIdx + 1);
	const hash = createHmac('sha256', config.sessionSecret).update(localPart).digest('hex');
	const prefix = hash.slice(0, 16);
	return domain ? `${prefix}@${domain}` : prefix;
}

/**
 * Pseudonymise a client IP address for structured logs (A3-L-18).
 *
 * A raw IP is personal data (GDPR). The non-redacting `logger` was carrying it
 * in several auth brute-force / rate-limit lines. We don't need the plaintext IP
 * in those logs — only a STABLE correlatable token so "same source" can be
 * traced across lines. HMAC-SHA-256 over the IP, keyed by `SESSION_SECRET`
 * (same rationale + rotation semantics as the email helper), truncated to 16
 * hex chars. The intentional audit trail (`audit_events.ipAddress`) keeps the
 * real IP — that is the controlled, access-gated sink; the log stream is not.
 */
export function pseudonymiseIpForLogs(ip: string): string {
	if (!ip) return '<empty>';
	return createHmac('sha256', config.sessionSecret).update(ip.trim()).digest('hex').slice(0, 16);
}
