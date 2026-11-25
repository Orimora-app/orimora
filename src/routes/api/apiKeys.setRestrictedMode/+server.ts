import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { setApiKeyRestrictedMode } from '#lib/server/services/api-keys.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	restrictedMode: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const updated = await setApiKeyRestrictedMode(
		event.locals.db,
		parsed.data.keyId,
		user.id,
		parsed.data.restrictedMode
	);
	if (!updated) return fail('API key not found', 404);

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
