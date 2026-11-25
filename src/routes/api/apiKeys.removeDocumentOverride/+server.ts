import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { apiKeys } from '#lib/server/db/schema/index.ts';
import { removeDocumentOverride } from '#lib/server/services/api-key-access.ts';
import { clearMcpAccessMap } from '#lib/server/mcp/access-map-store.ts';
import { eq, and } from 'drizzle-orm';
import { logAuditEvent } from '#lib/server/services/audit.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	documentId: z.string().uuid(),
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

	await removeDocumentOverride(
		event.locals.db,
		parsed.data.keyId,
		user.teamId,
		parsed.data.documentId
	);
	// A3-L-12: immediate MCP AccessMap invalidation (vs the 60s TTL lag).
	clearMcpAccessMap(user.teamId, parsed.data.keyId);

	// F-06-001: audit trail for per-document ACL override removal.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'api_key.remove_document_override',
		resourceType: 'api_key',
		resourceId: parsed.data.keyId,
		metadata: { documentId: parsed.data.documentId },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ success: true });
};
