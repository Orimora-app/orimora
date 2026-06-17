import type { Capability } from './capabilities';

/**
 * Computes a legacy `role` string from the new capability set, used as
 * a backwards-compatible value in `/api/v1/me` until v0.2.0 (ADR 0004).
 *
 * The mapping is **lossy**: a custom group with `settings.team_edit` but
 * no editor capabilities will be reported as `admin` because that single
 * capability is the strongest authority signal we have. External API
 * consumers that need finer-grained gating must read the `capabilities`
 * array instead — this helper exists purely to keep the deprecated
 * `role` field alive during the Sunset window.
 *
 * Mapping precedence (first match wins):
 *
 *   1. `isSystemAdmin: true`           → `'admin'`   — backstop flag
 *   2. has `settings.team_edit`        → `'admin'`   — strongest cap
 *   3. has `document.create`           → `'member'`  — write capability
 *   4. otherwise                       → `'viewer'`  — read-only
 *
 * Wildcard `'*'` capabilities (system-admin marker in `/api/v1/me`)
 * collapse to `'admin'` via rule (1) because the only path that
 * produces them already sets `isSystemAdmin: true`. The wildcard is
 * not checked here so this helper stays stateless and pure: feeding
 * `{ isSystemAdmin: false, capabilities: new Set(['*']) }` would
 * incorrectly return `'viewer'`, which is fine because such a state
 * cannot exist in practice (see `hooks.server.ts:authHandle`).
 */
export function computeLegacyRole(user: {
	isSystemAdmin: boolean;
	capabilities: Set<Capability>;
}): 'admin' | 'member' | 'viewer' {
	if (user.isSystemAdmin) return 'admin';
	if (user.capabilities.has('settings.team_edit')) return 'admin';
	if (user.capabilities.has('document.create')) return 'member';
	return 'viewer';
}
