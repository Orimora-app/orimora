import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, logAuditFromEvent } from '#lib/server/api-helpers.ts';
import { disableMfaWithCode, MfaError, MFA_CODE_MAX_LENGTH } from '#lib/server/services/mfa.ts';

const schema = z.object({ code: z.string().min(1).max(MFA_CODE_MAX_LENGTH) });

/**
 * Disables TOTP MFA (E2.5). Requires a current TOTP or backup code (proof of
 * possession) — an authenticated session alone is not enough. Audits
 * `mfa.disable`.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid input');

	try {
		await disableMfaWithCode(event.locals.db, user.id, parsed.data.code);
		await logAuditFromEvent(event, {
			action: 'mfa.disable',
			resourceType: 'user',
			resourceId: user.id,
			severity: 'warning',
		});
		return ok({ disabled: true });
	} catch (err) {
		if (err instanceof MfaError) return fail(err.message, 400);
		throw err;
	}
};
