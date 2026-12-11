import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { API_KEY_ACCESS_LEVELS, apiKeys } from '#lib/server/db/schema/index.ts';
import { setCollectionScopes } from '#lib/server/services/api-key-access.ts';
import { clearMcpAccessMap } from '#lib/server/mcp/access-map-store.ts';
import { findGrantRefusal } from '#lib/server/services/api-key-grants.ts';
import { eq, and } from 'drizzle-orm';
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

	// L-4: a key is never given a collection its issuer cannot access (the rule
	// lives in api-key-grants.ts, shared with key creation).
	const refusal = await findGrantRefusal(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		parsed.data.scopes
	);
	if (refusal?.reason === 'not_in_team') {
		return fail(
			`Collection IDs not found in your team: ${refusal.collectionIds.join(', ')}`,
			400
		);
	}
	if (refusal) return fail('Cannot grant API-key access to a collection you cannot access', 403);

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
