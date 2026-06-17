import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '$lib/server/api-helpers';
import { apiKeys } from '$lib/server/db/schema';
import { eq, and } from 'drizzle-orm';
import { logAuditEvent } from '$lib/server/services/audit';

const Schema = z.object({
	keyId: z.string().uuid(),
	restrictedMode: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const result = await event.locals.db
		.update(apiKeys)
		.set({ restrictedMode: parsed.data.restrictedMode })
		.where(and(eq(apiKeys.id, parsed.data.keyId), eq(apiKeys.userId, user.id)))
		.returning({ id: apiKeys.id });

	if (result.length === 0) return fail('API key not found', 404);

	// F-06-001: audit trail — restrictedMode flip changes data-access surface
	// from team-wide to per-collection. Critical for insider-threat detection.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'api_key.set_restricted_mode',
		resourceType: 'api_key',
		resourceId: parsed.data.keyId,
		metadata: { restrictedMode: parsed.data.restrictedMode },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ success: true, restrictedMode: parsed.data.restrictedMode });
};
