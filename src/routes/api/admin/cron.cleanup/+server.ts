import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { ok, fail } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { purgeExpiredTrash } from '#lib/server/services/document-cleanup.ts';
import {
	pruneOldNotifications,
	pruneOrphanedNotifications,
} from '#lib/server/services/notifications.ts';
import { purgeOrphanedAttachments } from '#lib/server/services/attachments.ts';
import { sweepDereferencedAttachments } from '#lib/server/services/attachment-gc.ts';
import { reconcileOrphanedStorage } from '#lib/server/services/storage/reconcile.ts';
import { purgeOldAuditEvents } from '#lib/server/services/audit.ts';
import { purgeExpiredOAuthRecords } from '#lib/server/auth/oauth/cleanup.ts';
import {
	listInvitationsNeedingReminder,
	markInvitationReminderSent,
	signInvitationId,
	buildSignedInviteUrl,
} from '#lib/server/services/invitations.ts';
import { renderInviteReminderEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { logger } from '#lib/server/logger.ts';
import { config, isS3Storage } from '#lib/server/config.ts';

/** One execution per 55 seconds — prevents invitation-reminder email spam if
 *  the cron fires multiple times in rapid succession (F-10-002). */
const RATE_LIMIT_KEY = 'cron:cleanup:global';
const RATE_LIMIT_WINDOW_SEC = 55;

/**
 * Constant-time bearer-token comparison (L-10). Avoids the char-by-char early
 * exit of `!==`. The length pre-check leaks only the secret's length (not its
 * content) and is required because `timingSafeEqual` throws on length mismatch.
 */
function tokenMatches(provided: string, expected: string): boolean {
	if (!expected) return false;
	const a = Buffer.from(provided);
	const b = Buffer.from(expected);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/**
 * Cron cleanup endpoint (run daily).
 * - Deletes documents trashed for more than 30 days.
 * - Sends one reminder email per pending invite (3+ days old, not yet reminded).
 * - Prunes read notifications older than 90 days. (X.11)
 * - Purges orphaned attachments (no document) older than 7 days. (X.10)
 * - Deletes audit events older than AUDIT_RETENTION_DAYS (default 365). (E1.4)
 *
 * Auth model (intentional, F-09-005 wontfix-by-design):
 * Authorization: Bearer <CRON_SECRET>. There is **no JSON body** to
 * validate — this is a parameter-less invocation. Skipping Zod here is
 * a deliberate exception to the workspace "validate every input" rule
 * because the entire attack surface collapses to the secret itself.
 * The operational contract that follows from this:
 *   1. CRON_SECRET MUST be ≥ 32 random chars (see .env.example).
 *   2. Rotate the secret if a host that holds it is decommissioned or
 *      if it ever ends up in any committed file / log line.
 *   3. The endpoint is idempotent — running it twice in the same
 *      window only re-checks the same thresholds, no double work.
 * If a future iteration starts accepting parameters (e.g. dry-run
 * flag, scoped sub-cleanup), THEN add a Zod schema and revisit the
 * exception above.
 */
export const POST: RequestHandler = async (event) => {
	const authHeader = event.request.headers.get('Authorization') ?? '';
	const token = authHeader.replace(/^Bearer\s+/, '');

	if (!tokenMatches(token, config.cronSecret)) {
		return fail('Unauthorized', 401);
	}

	// F-10-002: rate-limit to 1 execution per 55 s.  The primary attack vector
	// is invitation-reminder spam: a caller with a valid CRON_SECRET can fire
	// the endpoint 50× before `markInvitationReminderSent` commits, sending
	// thousands of reminder emails to all open invitations.
	const rl = await checkRateLimit(RATE_LIMIT_KEY, { max: 1, window: RATE_LIMIT_WINDOW_SEC });
	if (!rl.allowed) {
		logger.warn('cron.cleanup rate-limited — too many calls within window', {
			windowSec: RATE_LIMIT_WINDOW_SEC,
		});
		return fail('Rate limited — retry after a minute', 429);
	}

	// A3-M-40: fail-isolate each retention sweep. Previously a single throwing
	// purge (Promise.all, or any of the sequential steps) aborted the WHOLE
	// handler, silently stalling every remaining sweep (trash/notification/audit/
	// oauth) until the next day. Run each step independently, accumulate errors,
	// and return partial success — a failed sweep is logged (→ error tracker) but
	// does not block the others.
	const results: Record<string, unknown> = {};
	const errors: Array<{ step: string; message: string }> = [];

	async function step<T>(name: string, fn: () => Promise<T>): Promise<void> {
		try {
			results[name] = await fn();
		} catch (err) {
			errors.push({ step: name, message: err instanceof Error ? err.message : String(err) });
			logger.error('Cron cleanup step failed', { step: name, error: err });
		}
	}

	const db = event.locals.db;
	// Ordering preserved: orphaned-notification prune runs AFTER the trash purge
	// (F-21-007) so it also cleans notifications pointing at the just-purged rows.
	await step('purgedDocuments', () => purgeExpiredTrash(db, 30));
	await step('prunedNotifications', () => pruneOldNotifications(db));
	await step('purgedAttachments', () => purgeOrphanedAttachments(db));
	// Dereferenced-attachment GC (live). Marks attachments whose URL is no longer
	// referenced by any document/revision content and deletes them after the 48h
	// grace observed across runs (fail-safe: file before row). `mirrorYStateToDocumentContent`
	// keeps documents.content current so live Yjs edits are never wrongly swept.
	await step('sweptDereferencedAttachments', () => sweepDereferencedAttachments(db));
	// T8: sweep storage objects no DB row references (only on S3 — a best-effort
	// delete there can leave an orphan; the local FS is covered above + by the
	// synchronous delete path).
	await step('storageReconciled', async () =>
		isS3Storage() ? reconcileOrphanedStorage(db) : { skipped: true }
	);
	await step('prunedOrphanNotifications', () => pruneOrphanedNotifications(db));
	await step('oauthPurged', () => purgeExpiredOAuthRecords(db));
	// E1.4: audit retention runs after the SIEM/off-site export window.
	await step('auditEventsPurged', () => purgeOldAuditEvents(db, config.auditRetentionDays));

	await step('inviteRemindersSent', async () => {
		const reminderCandidates = await listInvitationsNeedingReminder(db);
		let inviteRemindersSent = 0;
		for (const row of reminderCandidates) {
			try {
				const sig = signInvitationId(row.id);
				const inviteUrl = buildSignedInviteUrl(row.id, sig);
				const inviterName = row.inviterName?.trim() || 'A teammate';
				const { subject, html, text } = renderInviteReminderEmail({
					teamName: row.teamName,
					inviterName,
					inviteUrl,
					// F-20-006: use locale stored at invite creation so reminders
					// respect the invitee's language preference.
					locale: row.locale,
					// F-20-007: apply the team's email branding to reminders too.
					brandColor: row.brandColor,
					logoUrl: row.logoUrl,
				});
				await queueEmail(row.email, subject, html, text);
				await markInvitationReminderSent(db, row.id);
				inviteRemindersSent++;
			} catch (err) {
				logger.error('Invite reminder failed for invitation', {
					error: err,
					invitationId: row.id,
				});
			}
		}
		return inviteRemindersSent;
	});

	const ranAt = new Date().toISOString();
	if (errors.length > 0) {
		logger.error('Cron cleanup completed with errors', {
			...results,
			failedSteps: errors.map((e) => e.step),
			auditRetentionDays: config.auditRetentionDays,
		});
	} else {
		logger.info('Cron cleanup completed', {
			...results,
			auditRetentionDays: config.auditRetentionDays,
		});
	}

	// Partial success: the sweeps that ran are reported; failed ones appear in
	// `errors` (and were logged). 200 so a single flaky sweep doesn't mark the
	// whole cron down — monitoring keys off the logged errors / `errors` array.
	return ok({ ...results, errors, ranAt });
};
