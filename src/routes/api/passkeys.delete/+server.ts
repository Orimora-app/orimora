import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { deletePasskey } from '#lib/server/services/webauthn.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	// A3-M-7: removing a factor is sensitive (gate-stripping for passkey-only
	// users) — require recent re-verification.
	await requireStepUp(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Invalid input');
	}

	const deleted = await deletePasskey(event.locals.db, user.id, parsed.data.id);
	if (!deleted) return fail('Passkey not found', 404);

	// F-06-001: audit trail for passkey deletion. Removes an authentication
	// factor — must be detectable to investigate suspicious account activity
	// (e.g. attacker drops the legitimate user's passkey after stealing a session).
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'passkey.delete',
		resourceType: 'passkey',
		resourceId: parsed.data.id,
		ipAddress: auditClientAddress(event),
	});

	return ok({ deleted: true });
};
