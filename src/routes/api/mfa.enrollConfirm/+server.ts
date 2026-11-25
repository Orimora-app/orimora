import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, logAuditFromEvent } from '#lib/server/api-helpers.ts';
import { confirmEnrollment, MfaError } from '#lib/server/services/mfa.ts';

const schema = z.object({ code: z.string().min(1).max(20) });

/**
 * Confirms TOTP enrollment with a code (E2.5): marks MFA active and returns the
 * one-time backup codes. Audits `mfa.enroll`.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid input');

	try {
		const { backupCodes } = await confirmEnrollment(event.locals.db, user.id, parsed.data.code);
		await logAuditFromEvent(event, {
			action: 'mfa.enroll',
			resourceType: 'user',
			resourceId: user.id,
		});
		return ok({ backupCodes });
	} catch (err) {
		if (err instanceof MfaError) return fail(err.message, 400);
		throw err;
	}
};
