import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { renamePasskey } from '#lib/server/services/webauthn.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const schema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(100).trim(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Invalid input');
	}

	const renamed = await renamePasskey(event.locals.db, user.id, parsed.data.id, parsed.data.name);
	if (!renamed) return fail('Passkey not found', 404);

	// F-06-001: audit trail for passkey rename (low-severity, but part of the
	// auth-material event timeline for completeness).
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'passkey.rename',
		resourceType: 'passkey',
		resourceId: parsed.data.id,
		metadata: { name: parsed.data.name },
		ipAddress: auditClientAddress(event),
	});

	return ok({ renamed: true });
};
