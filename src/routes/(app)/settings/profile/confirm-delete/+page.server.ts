import { auditClientAddress } from '#lib/server/api-helpers.ts';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	confirmAccountDeletion,
	peekAccountDeletionToken,
} from '#lib/server/services/account-deletion.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

/**
 * Confirm-page for the F-03-006 two-step account-deletion flow.
 *
 * GET (load): peeks the token (NO mutation) and renders an "Are you sure?"
 *   UI. This makes the page safe to visit by email link-preview bots
 *   (Outlook Safe Links, Mimecast, Proofpoint), which would otherwise
 *   claim the token on prefetch and silently delete the account.
 *
 * POST (default action): atomically claims the token, anonymises the
 *   user, revokes all sessions. The session cookie is then stale; we
 *   redirect to /login where the next request will fail validation and
 *   the cookie will be cleared by the auth middleware.
 *
 * The session cookie itself is NOT cleared here (we don't have to —
 * the underlying user row is now suspended, so `validateSession` will
 * reject every subsequent request with that cookie). Skipping the
 * explicit cookie-delete keeps the implementation small and avoids
 * conflicts if the user has parallel tabs.
 */

export const load: PageServerLoad = async ({ url, locals }) => {
	const token = url.searchParams.get('token');

	if (!token) {
		return { state: 'error' as const, error: 'Missing confirmation token.' };
	}

	const result = await peekAccountDeletionToken(locals.db, token);
	if ('error' in result) {
		return { state: 'error' as const, error: result.error };
	}

	return {
		state: 'pending' as const,
		email: result.email,
		expiresAt: result.expiresAt.toISOString(),
		token,
	};
};

export const actions: Actions = {
	default: async ({ request, locals, getClientAddress }) => {
		const formData = await request.formData();
		const token = formData.get('token');

		if (typeof token !== 'string' || token.length === 0) {
			return fail(400, { error: 'Missing confirmation token.' });
		}

		const result = await confirmAccountDeletion(locals.db, token);
		if ('error' in result) {
			return fail(400, { error: result.error });
		}

		logger.info('Account deletion confirmed via two-step flow', {
			userId: result.userId,
		});

		// F-06-001: audit trail for the actual destructive step. The user has
		// already been anonymised by confirmAccountDeletion, so actorId points
		// at a now-suspended/anonymised user row — but the event itself remains
		// for forensic timelines. teamId is captured BEFORE detachment by the
		// service so the row is correctly team-scoped.
		await auditBestEffort(locals.db, {
			teamId: result.teamId,
			actorId: result.userId,
			action: 'account.deletion_confirmed',
			resourceType: 'user',
			resourceId: result.userId,
			ipAddress: auditClientAddress({ getClientAddress }),
		});

		// Sessions for this user are gone (deleted by `confirmAccountDeletion`).
		// The redirect target's auth middleware will see the cookie's session
		// row no longer exists and clear the cookie automatically.
		redirect(303, '/login?accountDeleted=1');
	},
};
