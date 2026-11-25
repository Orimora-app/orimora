import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import {
	setUploadsBackupMode,
	getUploadsBackupMode,
	UPLOADS_BACKUP_MODES,
} from '#lib/server/services/backup-uploads-mode.ts';

const BodySchema = z.object({ mode: z.enum(UPLOADS_BACKUP_MODES) });

/**
 * Sets the S3 uploads-backup mode (`provider` | `replicate`). This is
 * instance-wide state (every team's uploads), so — like the off-site
 * destination — it requires a system administrator, not just `settings.backup`.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}
	if (!(user.isSystemAdmin ?? false)) {
		return fail('Uploads-backup mode requires a system administrator', 403);
	}

	const body = await parseBody(event);
	const parsed = BodySchema.safeParse(body);
	if (!parsed.success) return fail('Invalid uploads-backup mode', 400);

	await setUploadsBackupMode(event.locals.db, parsed.data.mode);
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'settings.backup.uploads_mode_set',
		resourceType: 'backup',
		metadata: { mode: parsed.data.mode },
	});

	return ok({ mode: await getUploadsBackupMode(event.locals.db) });
};
