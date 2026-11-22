import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import type { Actions, PageServerLoad } from './$types';
import {
	verifyInviteToken,
	verifyInviteSignedLink,
	acceptInvitation,
	acceptInvitationBySignedLink,
	InviteAccountConflictError,
} from '$lib/server/services/invitations';
import { createLoginSession, SESSION_COOKIE } from '$lib/server/auth/session';
import { FirstAccountRestrictedError } from '$lib/server/auth/account-creation';
import { notify, notifyMany } from '$lib/server/services/notify';
import { listTeamUserIdsExcluding, mergeUserPreferences } from '$lib/server/services/users';
import { eq } from 'drizzle-orm';
import { users } from '$lib/server/db/schema';
import { isProd } from '$lib/server/config';
import { logger } from '$lib/server/logger';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '$lib/i18n-config';

const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

const uuidSchema = z.string().uuid();

export const load: PageServerLoad = async ({ url, locals }) => {
	const token = url.searchParams.get('token');
	const inviteIdRaw = url.searchParams.get('id');
	const inviteSig = url.searchParams.get('sig');

	if (token) {
		const details = await verifyInviteToken(locals.db, token);

		if (!details) {
			error(400, {
				message: 'This invitation is invalid or has expired.',
				code: 'INVALID_TOKEN',
			});
		}

		const inviteEmail = details.email.toLowerCase();
		const sessionEmail = locals.user?.email?.toLowerCase() ?? null;
		const accountMismatch = Boolean(locals.user && sessionEmail !== inviteEmail);

		return {
			mode: 'token' as const,
			teamName: details.teamName,
			email: details.email,
			role: details.role,
			token,
			inviteId: null as string | null,
			inviteSig: null as string | null,
			accountMismatch,
			sessionEmail: locals.user?.email ?? null,
		};
	}

	if (inviteIdRaw && inviteSig) {
		const parsedId = uuidSchema.safeParse(inviteIdRaw);
		if (!parsedId.success) {
			error(400, { message: 'Invalid invitation link.', code: 'INVALID_INVITE_ID' });
		}

		const details = await verifyInviteSignedLink(locals.db, parsedId.data, inviteSig);

		if (!details) {
			error(400, {
				message: 'This invitation is invalid or has expired.',
				code: 'INVALID_TOKEN',
			});
		}

		const inviteEmail = details.email.toLowerCase();
		const sessionEmail = locals.user?.email?.toLowerCase() ?? null;
		const accountMismatch = Boolean(locals.user && sessionEmail !== inviteEmail);

		return {
			mode: 'signed' as const,
			teamName: details.teamName,
			email: details.email,
			role: details.role,
			token: '',
			inviteId: parsedId.data,
			inviteSig,
			accountMismatch,
			sessionEmail: locals.user?.email ?? null,
		};
	}

	error(400, {
		message: 'Missing invitation link. Open the link from your email.',
		code: 'MISSING_TOKEN',
	});
};

export const actions: Actions = {
	accept: async ({ request, locals, cookies }) => {
		const formData = await request.formData();
		const token = formData.get('token');
		const inviteId = formData.get('inviteId');
		const inviteSig = formData.get('inviteSig');

		let details:
			| Awaited<ReturnType<typeof verifyInviteToken>>
			| Awaited<ReturnType<typeof verifyInviteSignedLink>>
			| null = null;

		if (typeof token === 'string' && token.length > 0) {
			details = await verifyInviteToken(locals.db, token);
		} else if (typeof inviteId === 'string' && typeof inviteSig === 'string') {
			const parsedId = uuidSchema.safeParse(inviteId);
			if (!parsedId.success) {
				return fail(400, { acceptError: 'Invalid invitation.' });
			}
			details = await verifyInviteSignedLink(locals.db, parsedId.data, inviteSig);
		} else {
			return fail(400, { acceptError: 'Missing invitation.' });
		}

		if (!details) {
			return fail(400, { acceptError: 'This invitation is invalid or has expired.' });
		}

		const inviteEmail = details.email.toLowerCase();
		if (locals.user && locals.user.email.toLowerCase() !== inviteEmail) {
			return fail(403, {
				acceptError:
					'You are signed in with a different account. Sign out first, then accept the invitation.',
			});
		}

		let userId: string | null = null;
		try {
			if (typeof token === 'string' && token.length > 0) {
				userId = await acceptInvitation(locals.db, token);
			} else if (typeof inviteId === 'string' && typeof inviteSig === 'string') {
				const parsedId = uuidSchema.safeParse(inviteId);
				if (!parsedId.success) {
					return fail(400, { acceptError: 'Invalid invitation.' });
				}
				userId = await acceptInvitationBySignedLink(locals.db, parsedId.data, inviteSig);
			}
		} catch (err) {
			// A3-H-3: an existing account that belongs to another team cannot be
			// moved by accepting an invite — surface a clear conflict, not a 500.
			if (err instanceof InviteAccountConflictError) {
				return fail(409, { acceptError: err.message });
			}
			// An instance without any account: the operator creates the first one.
			if (err instanceof FirstAccountRestrictedError) {
				return fail(403, { acceptError: err.message });
			}
			throw err;
		}

		if (!userId) {
			return fail(400, { acceptError: 'Could not accept this invitation.' });
		}

		// One-time welcome overlay on /home explaining the passwordless login.
		// Best effort: a failed preference write must never fail the accept.
		try {
			await mergeUserPreferences(locals.db, userId, details.teamId, { showWelcome: true });
		} catch (err) {
			logger.warn('Could not flag welcome overlay after invite accept', { err });
		}

		const needsNewSession = !locals.user || locals.user.id !== userId;
		if (needsNewSession) {
			const sessionId = await createLoginSession(locals.db, userId);
			cookies.set(SESSION_COOKIE, sessionId, {
				path: '/',
				httpOnly: true,
				secure: isProd,
				sameSite: 'lax',
				maxAge: SESSION_MAX_AGE,
			});
		}

		const [newUser] = await locals.db
			.select({ name: users.name, email: users.email, locale: users.locale })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);

		if (newUser?.locale) {
			cookies.set(LOCALE_COOKIE_NAME, newUser.locale, LOCALE_COOKIE_OPTIONS);
		}

		const newUserLabel = newUser?.name ?? newUser?.email ?? 'Someone';
		if (details.invitedById) {
			notify(locals.db, {
				userId: details.invitedById,
				teamId: details.teamId,
				template: { type: 'invite_accepted', actorLabel: newUserLabel },
				entityId: userId,
				entityType: 'user',
				url: '/settings/members',
			}).catch((err) => {
				logger.error('Notify inviter after invite accept failed', { err });
			});
		}

		let teammateIds = await listTeamUserIdsExcluding(locals.db, details.teamId, userId);
		if (details.invitedById) {
			teammateIds = teammateIds.filter((id) => id !== details.invitedById);
		}
		if (teammateIds.length > 0) {
			void notifyMany(locals.db, teammateIds, {
				teamId: details.teamId,
				template: {
					type: 'member_joined',
					actorLabel: newUser?.name ?? newUser?.email ?? details.email,
					teamName: details.teamName,
				},
				entityId: userId,
				entityType: 'user',
				actorId: userId,
				url: '/settings/members',
			});
		}

		redirect(303, '/home');
	},
};
