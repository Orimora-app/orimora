import type { Capability } from '#lib/server/policies/capabilities.ts';

/**
 * Client-side capability check for UI visibility.
 *
 * IMPORTANT: This is for show/hide only. The server is the single source of
 * truth for all permission enforcement. Never skip server-side checks based
 * on this helper.
 *
 * @param capabilities - Array of capability strings from `data.capabilities`
 * @param cap - The capability to check
 */
export function canClient(capabilities: string[], cap: Capability): boolean {
	// '*' is set for system admins in the hook
	return capabilities.includes('*') || capabilities.includes(cap);
}
