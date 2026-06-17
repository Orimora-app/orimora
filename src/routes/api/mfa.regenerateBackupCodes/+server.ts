import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, logAuditFromEvent } from '$lib/server/api-helpers';
import { verifyForLogin, resetBackupCodes } from '$lib/server/services/mfa';

const schema = z.object({ code: z.string().min(1).max(20) });

/**
 * Regenerates the MFA backup codes (E2.5). Requires a current TOTP or backup
 * code; replaces the whole set and returns the new codes once. Audits
 * `mfa.regenerate_backup_codes`.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid input');

	const method = await verifyForLogin(event.locals.db, user.id, parsed.data.code);
	if (!method) return fail('Invalid code', 400);

	const backupCodes = await resetBackupCodes(event.locals.db, user.id);
	await logAuditFromEvent(event, {
		action: 'mfa.regenerate_backup_codes',
		resourceType: 'user',
		resourceId: user.id,
	});
	return ok({ backupCodes });
};
