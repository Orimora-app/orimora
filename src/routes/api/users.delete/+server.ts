import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import {
	requestAccountDeletion,
	buildAccountDeletionConfirmUrl,
} from '#lib/server/services/account-deletion.ts';
import { teamWouldLoseLastAdmin } from '#lib/server/services/users.ts';
import { renderAccountDeletionConfirmEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

/**
 * F-03-006 — Account-Loss-by-Click defense.
 *
 * Pre-fix this endpoint hard-deleted (anonymised + suspended) the caller's
 * account on a single Cookie-authenticated request. SameSite=Lax does NOT
 * block top-level form-submits, so a phishing tab with
 * `<form action="/api/users.delete" method="POST">` could nuke the account
 * in one click. There was also no server-side phrase check — the existing
 * UI's "type DELETE to confirm" was purely cosmetic.
 *
 * Post-fix: this endpoint is a *request* step. It validates the typed
 * confirmation phrase server-side, generates a single-use 1 h token, and
 * emails the live confirmation link to the user's current address. Only
 * by following that link (proving inbox control) does the user actually
 * trigger `confirmAccountDeletion` and the irreversible-ish anonymisation.
 *
 * Same architectural shape as `users.requestEmailChange` (F-01-003),
 * intentionally — keeping all "sensitive account mutation" flows on the
 * same two-step pattern makes future reviewers' lives easier.
 *
 * Defense extras:
 *   - `confirmPhrase` is checked server-side against the i18n phrase the
 *     UI shows. We accept BOTH the English and German variants because
 *     a user's locale may have changed between page-load and submit;
 *     constant-time comparison is unnecessary (the phrase is public).
 *   - Per-user rate-limit: 3 requests / hour, fail-closed. Stops both
 *     accidental double-clicks and email-bombing the user's inbox.
 *   - On success the user STAYS LOGGED IN — the actual revocation happens
 *     on confirm. Keeps the UX recoverable: a user who changes their
 *     mind can simply ignore the email + cancel via Settings.
 */
const REQUEST_RATE_LIMIT_MAX = 3;
const REQUEST_RATE_LIMIT_WINDOW_SEC = 60 * 60;

/**
 * Accepted confirmation phrases (i18n). MUST stay in sync with the UI's
 * `m.settings_profile_delete_phrase()` (currently "delete my account" in
 * both en + de — the de variant intentionally mirrors en so the user
 * cannot accidentally trigger via untranslated text). Lower-cased compare
 * so casing differences don't lock the user out. Stored as a Set for O(1)
 * future-proofing if more locales are added.
 */
const ACCEPTED_DELETE_PHRASES: ReadonlySet<string> = new Set([
	'delete my account', // en + de (current UI value)
]);

const requestSchema = z.object({
	confirmPhrase: z.string().min(1).max(64),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	const limit = await checkRateLimit(`users.requestDelete:${user.id}`, {
		max: REQUEST_RATE_LIMIT_MAX,
		window: REQUEST_RATE_LIMIT_WINDOW_SEC,
		failClosed: true,
	});
	if (!limit.allowed) {
		return fail(
			'Too many account-deletion requests. Please wait an hour before trying again.',
			429
		);
	}

	const body = await parseBody(event);
	const parsed = requestSchema.safeParse(body);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Confirmation phrase required', 400);
	}

	const phrase = parsed.data.confirmPhrase.trim().toLowerCase();
	if (!ACCEPTED_DELETE_PHRASES.has(phrase)) {
		return fail('Confirmation phrase is incorrect.', 400);
	}

	// D-1: don't let the last admin delete themselves and orphan the team.
	// Checked up front for a clear message; re-checked at confirm time
	// (account-deletion.ts) as the authoritative guard.
	if (user.teamId && (await teamWouldLoseLastAdmin(event.locals.db, user.teamId, user.id))) {
		return fail(
			'You are the last administrator of your workspace. Transfer admin rights to another member (or delete the workspace) before deleting your account.',
			409
		);
	}

	const result = await requestAccountDeletion(event.locals.db, user.id);
	if (!result) {
		// User already suspended / vanished. Generic message — don't expose
		// account state to a possibly-compromised session.
		return fail('Account deletion is not available for this account.', 409);
	}

	const confirmUrl = buildAccountDeletionConfirmUrl(result.token);
	const { subject, html, text } = renderAccountDeletionConfirmEmail({
		userName: result.userName,
		confirmUrl,
		locale: result.locale,
	});

	try {
		await queueEmail(result.email, subject, html, text);
	} catch (err) {
		logger.error('Account-deletion confirmation email queue failed', {
			userId: user.id,
			error: err instanceof Error ? err.message : String(err),
		});
		return fail('Failed to send confirmation email. Please try again later.', 500);
	}

	// F-06-001: audit trail for the REQUEST step. The actual deletion is logged
	// in confirm-delete/+page.server.ts after the user clicks the email link.
	// Logging both ends of the flow lets forensics distinguish "abandoned
	// request" (request logged, no confirm) from "successful deletion".
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'account.deletion_requested',
		resourceType: 'user',
		resourceId: user.id,
		ipAddress: auditClientAddress(event),
	});

	return ok({
		message: 'Confirmation email sent. Please check your inbox to finalise deletion.',
	});
};
