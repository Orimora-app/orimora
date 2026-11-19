/**
 * GET /api/v1/me — basic info about the authenticated user/team.
 *
 * Used by the n8n credential test to validate API keys, and by integrations
 * (MCP clients, custom bots) to discover what the caller is allowed to do.
 *
 * ## Response shape
 *
 * ```json
 * {
 *   "data": {
 *     "id": "uuid",
 *     "name": "...",
 *     "email": "...",
 *     "teamId": "uuid",
 *     "capabilities": ["document.create", ...] | ["*"]
 *   }
 * }
 * ```
 *
 * Clients gate on `capabilities`. The legacy `role` field (`admin` / `member` /
 * `viewer`) was removed after its announced Sunset on 2026-11-15 (ADR 0004).
 *
 * ## Capabilities loading
 *
 * For cookie-session auth, `event.locals.user.capabilities` is pre-loaded
 * by `validateSession` (ADR 0004 Phase 1.1). For API-key auth, the hook
 * intentionally leaves it as an empty `Set` (lazy contract — most v1
 * endpoints do not need capabilities, so the per-request DB hit would be
 * wasted). `/me` therefore branches: sysadmin → wildcard sentinel; cookie
 * session → use the pre-loaded set; API-key path → load on demand.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import { requireUser } from '$lib/server/api-helpers';
import { loadUserCapabilities } from '$lib/server/services/capabilities';
import type { Capability } from '$lib/server/policies/capabilities';

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	const capabilitySet: Set<Capability> = user.isSystemAdmin
		? new Set<Capability>(['*' as Capability])
		: user.capabilities.size > 0
			? user.capabilities
			: await loadUserCapabilities(event.locals.db, user.id, user.teamId);

	return json({
		data: {
			id: user.id,
			name: user.name,
			email: user.email,
			teamId: user.teamId,
			capabilities: [...capabilitySet].sort(),
		},
	});
};
