import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { API_KEY_ACCESS_LEVELS, apiKeys, collections } from '#lib/server/db/schema/index.ts';
import { setCollectionScopes } from '#lib/server/services/api-key-access.ts';
import { clearMcpAccessMap } from '#lib/server/mcp/access-map-store.ts';
import { canAccessCollection } from '#lib/server/services/access-control.ts';
import { eq, and, inArray, isNull } from 'drizzle-orm';
import { logAuditEvent } from '#lib/server/services/audit.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	scopes: z.array(
		z.object({
			collectionId: z.string().uuid(),
			access: z.enum(API_KEY_ACCESS_LEVELS),
		})
	),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const [key] = await event.locals.db
		.select({ id: apiKeys.id })
		.from(apiKeys)
		.where(and(eq(apiKeys.id, parsed.data.keyId), eq(apiKeys.userId, user.id)))
		.limit(1);

	if (!key) return fail('API key not found', 404);

	const requestedIds = parsed.data.scopes.map((s) => s.collectionId);
	if (requestedIds.length > 0) {
		const validRows = await event.locals.db
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.teamId, user.teamId),
					inArray(collections.id, requestedIds),
					isNull(collections.deletedAt)
				)
			);
		const validIds = new Set(validRows.map((r) => r.id));
		const invalid = requestedIds.filter((id) => !validIds.has(id));
		if (invalid.length > 0) {
			return fail(`Collection IDs not found in your team: ${invalid.join(', ')}`, 400);
		}

		// L-4: a user must not scope a key to a RESTRICTED collection they were
		// excluded from (the key would otherwise carry an explicit access grant
		// broader than the issuer's own). Granting `none` (hide) is always fine.
		// Read-visibility is the gate; runtime ACL still applies per request.
		const access = {
			userId: user.id,
			teamId: user.teamId,
			isSystemAdmin: user.isSystemAdmin ?? false,
		};
		for (const scope of parsed.data.scopes) {
			if (scope.access === 'none') continue;
			if (!(await canAccessCollection(event.locals.db, access, scope.collectionId))) {
				return fail('Cannot grant API-key access to a collection you cannot access', 403);
			}
		}
	}

	await setCollectionScopes(event.locals.db, parsed.data.keyId, user.teamId, parsed.data.scopes);
	// A3-L-12: bust the MCP per-process AccessMap cache so the scope change takes
	// effect immediately instead of lingering up to the 60s TTL.
	clearMcpAccessMap(user.teamId, parsed.data.keyId);

	// F-06-001: audit trail — collection-scope changes alter the per-key ACL surface.
	// Metadata captures the count + access levels to enable forensic queries
	// ("show me all api_key.set_collection_scopes events with write access").
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'api_key.set_collection_scopes',
		resourceType: 'api_key',
		resourceId: parsed.data.keyId,
		metadata: {
			scopeCount: parsed.data.scopes.length,
			accessLevels: [...new Set(parsed.data.scopes.map((s) => s.access))],
		},
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ success: true });
};
