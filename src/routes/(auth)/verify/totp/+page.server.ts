import { auditClientAddress } from '#lib/server/api-helpers.ts';
import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '#lib/server/db/schema/index.ts';
import { MFA_CODE_MAX_LENGTH, verifyForLogin } from '#lib/server/services/mfa.ts';
import { createLoginSession, SESSION_COOKIE } from '#lib/server/auth/session.ts';
import {
	MFA_PENDING_COOKIE,
	readMfaPending,
	verifyMfaPending,
} from '#lib/server/auth/mfa-pending.ts';
import { isSafeOAuthRedirectPath } from '#lib/server/auth/oauth-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { recordBackupCodeUse } from '#lib/server/services/mfa-recovery.ts';
import { recordAuthAttempt } from '#lib/server/observability/metrics.ts';
import { isProd } from '#lib/server/config.ts';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '#lib/i18n-config.ts';
import { logger } from '#lib/server/logger.ts';
import type { Actions, PageServerLoad } from './$types';
import { APP_START_PATH } from '#lib/utils/start-preferences.ts';

const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const schema = z.object({ code: z.string().min(1).max(MFA_CODE_MAX_LENGTH) });

export const load: PageServerLoad = async ({ cookies }) => {
	// No valid pending cookie → restart sign-in.
	if (!verifyMfaPending(cookies.get(MFA_PENDING_COOKIE))) redirect(303, '/login');
	return {};
};

export const actions: Actions = {
	default: async (event) => {
		const { cookies, locals, getClientAddress } = event;
		const pending = readMfaPending(cookies.get(MFA_PENDING_COOKIE));
		if (!pending) redirect(303, '/login');
		const { userId } = pending;

		const parsed = schema.safeParse(Object.fromEntries(await event.request.formData()));
		if (!parsed.success) return fail(400, { error: 'Enter your code.' });

		// Brute-force gate on the second factor — fail-closed on Redis-down.
		const { allowed } = await checkRateLimit(`mfa:verify:${userId}`, {
			max: 5,
			window: 60,
			failClosed: true,
		});
		if (!allowed) {
			return fail(429, { error: 'Too many attempts. Please wait a moment and try again.' });
		}

		const [user] = await locals.db
			.select({ id: users.id, teamId: users.teamId, locale: users.locale })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (!user) redirect(303, '/login');

		const method = await verifyForLogin(locals.db, userId, parsed.data.code);
		if (!method) {
			recordAuthAttempt('totp', 'failure');
			if (user.teamId) {
				await auditBestEffort(locals.db, {
					teamId: user.teamId,
					actorId: user.id,
					action: 'mfa.verify_failed',
					resourceType: 'user',
					resourceId: user.id,
					outcome: 'failure',
					severity: 'warning',
					ipAddress: auditClientAddress({ getClientAddress }),
				});
			}
			return fail(400, { error: 'Invalid code. Try again or use a backup code.' });
		}

		// Second factor passed — now create the real session.
		recordAuthAttempt('totp', 'success');
		// A spent backup code leaves a trace: audit entry, and a notice when few are left.
		if (method === 'backup') {
			await recordBackupCodeUse(locals.db, {
				userId,
				context: 'login',
				ipAddress: getClientAddress(),
			});
		}
		const sessionId = await createLoginSession(locals.db, userId, pending.authMethod);
		cookies.set(SESSION_COOKIE, sessionId, {
			path: '/',
			httpOnly: true,
			secure: isProd,
			sameSite: 'lax',
			maxAge: SESSION_MAX_AGE,
		});
		cookies.delete(MFA_PENDING_COOKIE, { path: '/' });
		if (user.locale) cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);
		logger.info('User completed TOTP second factor', { userId, method });

		// The TOTP form posts to the page's own URL, so a `?next=` carried from
		// /verify survives into this action. Re-validated — URL is user input.
		const rawNext = event.url.searchParams.get('next');
		const next = rawNext && isSafeOAuthRedirectPath(rawNext) ? rawNext : null;
		redirect(303, next ?? APP_START_PATH);
	},
};
