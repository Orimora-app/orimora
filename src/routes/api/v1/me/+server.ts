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
 *     "role": "admin" | "member" | "viewer",   // DEPRECATED — see below
 *     "capabilities": ["document.create", ...] | ["*"]
 *   }
 * }
 * ```
 *
 * ## `role` deprecation (ADR 0004, F-04-009)
 *
 * The `role` field is the legacy permission signal from before the group/
 * capability model. New clients MUST gate on `capabilities` instead. The
 * field is **computed** from the capability set via `computeLegacyRole`
 * (Phase 1.2 — previously read directly from `users.role`, which is now
 * nullable and will be dropped in v0.2.0).
 *
 * Sunset signalling:
 *
 * - `Sunset` response header carries the v0.2.0 removal date.
 * - `Link rel="deprecation"` points at the ADR for the migration guide.
 *
 * The endpoint itself is NOT being deprecated — only the `role` field
 * inside the response. We therefore do **not** set a `Deprecation: true`
 * header (which RFC 9745 scopes to the whole resource).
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
import { computeLegacyRole } from '$lib/server/policies/legacy-role';

/**
 * IMF-fixdate (RFC 7231 §7.1.1.1) of the planned removal. Aligned with
 * the ADR-0004 v0.2.0 target. Kept as a Date so the format stays
 * machine-checked; `toUTCString()` produces the canonical wire format.
 */
const ROLE_FIELD_SUNSET = new Date(Date.UTC(2026, 10, 15, 0, 0, 0));

const ROLE_FIELD_DEPRECATION_DOC_URL = 'https://docs.orimora.com/guides/api-overview/';

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	const capabilitySet: Set<Capability> = user.isSystemAdmin
		? new Set<Capability>(['*' as Capability])
		: user.capabilities.size > 0
			? user.capabilities
			: await loadUserCapabilities(event.locals.db, user.id, user.teamId);

	const role = computeLegacyRole({
		isSystemAdmin: user.isSystemAdmin,
		capabilities: capabilitySet,
	});

	return json(
		{
			data: {
				id: user.id,
				name: user.name,
				email: user.email,
				teamId: user.teamId,
				/** @deprecated Removal scheduled for v0.2.0. Use `capabilities`. */
				role,
				capabilities: [...capabilitySet].sort(),
			},
		},
		{
			headers: {
				Sunset: ROLE_FIELD_SUNSET.toUTCString(),
				Link: `<${ROLE_FIELD_DEPRECATION_DOC_URL}>; rel="deprecation"; type="text/html"`,
			},
		}
	);
};
