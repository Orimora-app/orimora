import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, fail } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { buildUserExportZip } from '#lib/server/services/user-export.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * GDPR self-service data export (E1.5).
 *
 * Streams a ZIP of the requesting user's own profile, documents, comments,
 * audit events and uploaded files. Limited to once per 24 h per user. Records
 * an `account.export_downloaded` audit event.
 */
export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	// A3-L-4: the full PII archive is exactly what a session-hijacker wants — make
	// a factor-holder re-verify before exfiltrating it (soft-gate for factorless).
	await requireStepUp(event);

	// 1 export per user per 24 h. Not fail-closed: a Redis blip should not block
	// a data-subject-rights request — worst case is an extra export.
	const rl = await checkRateLimit(`user-export:${user.id}`, { max: 1, window: 86400 });
	if (!rl.allowed) {
		return fail('You can export your data once per 24 hours. Please try again later.', 429);
	}

	let archive: Uint8Array;
	try {
		archive = await buildUserExportZip(event.locals.db, user.id);
	} catch (err) {
		logger.error('user-export: failed to build archive', { error: err, userId: user.id });
		return fail('Export failed. Please try again later.', 500);
	}

	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'account.export_downloaded',
		resourceType: 'user',
		resourceId: user.id,
		metadata: { bytes: archive.byteLength },
		ipAddress: event.getClientAddress(),
	});

	const stamp = new Date().toISOString().slice(0, 10);
	return new Response(new Uint8Array(archive), {
		headers: {
			'Content-Type': 'application/zip',
			'Content-Disposition': `attachment; filename="orimora-export-${stamp}.zip"`,
			'Cache-Control': 'no-store',
		},
	});
};
