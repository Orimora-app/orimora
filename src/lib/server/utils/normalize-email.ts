/**
 * Single source of truth for email identity normalization (audit C1).
 *
 * Email lookups and inserts must use the SAME normalized form everywhere, or a
 * call-site that forgets `.trim()`/`.toLowerCase()` drifts into "user not found"
 * for an address that does exist. This replaces the ~18 inline
 * `.toLowerCase().trim()` call-sites incrementally (from Phase 2 onward); new
 * code must use this helper rather than re-implementing the rule.
 */
export function normalizeEmail(raw: string): string {
	return raw.trim().toLowerCase();
}
