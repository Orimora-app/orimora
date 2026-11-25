import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	toServiceActor,
	fail,
	parseQuery,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { buildTeamExportZip } from '#lib/server/services/collection-zip.ts';
import { z } from 'zod';

const querySchema = z.object({ format: z.enum(['md', 'html']).default('md') });

/**
 * Closes F-03-027 (P0) — Mass-Data-Exfiltration via team export, and
 * F-03-027b (P1) — bypass of per-collection ACL inside the underlying
 * `buildTeamExportZip` service.
 *
 * Two-tier defense:
 *   1. Route-level `settings.backup` capability gate (Admins-only). Semantically
 *      a full team export IS a self-service backup, and `settings.backup` is
 *      in the Admins-only set (excluded from Editors / Members / Viewers).
 *   2. Service-level per-collection ACL filter via `assertResourceAccess`.
 *      An Admin who legitimately holds `settings.backup` but does NOT have a
 *      `read` permission on a specific Restricted-Collection now silently
 *      gets that collection skipped from the ZIP. The skipped count is
 *      surfaced via `X-Export-Excluded-Count` so the operator can see when
 *      a backup is partial and chase the missing ACL grants.
 *
 * System admins (`actor.isSystemAdmin`) bypass step 2 inside `assertResourceAccess`
 * — they always export every collection, matching the disaster-recovery use case.
 */
export const GET: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	const { format } = parseQuery(event, querySchema);
	const actor = toServiceActor(event);

	try {
		const { filename, body, excludedCount } = await buildTeamExportZip(
			event.locals.db,
			actor,
			format
		);
		const buf = Buffer.from(body);
		return new Response(buf, {
			headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${filename}"`,
				'Content-Length': String(buf.byteLength),
				'X-Export-Excluded-Count': String(excludedCount),
			},
		});
	} catch (err) {
		return fail(err instanceof Error ? err.message : 'Export failed', 500);
	}
};
