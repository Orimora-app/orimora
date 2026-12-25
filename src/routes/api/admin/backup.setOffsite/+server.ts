import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import {
	offsiteConfigSchema,
	setOffsiteConfig,
	clearOffsiteConfig,
	getOffsiteStatus,
	type OffsiteConfigInput,
} from '#lib/server/services/backup-offsite.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';
import { logger } from '#lib/server/logger.ts';

const BodySchema = z.union([z.object({ clear: z.literal(true) }), offsiteConfigSchema]);

/** DR-15: save (or clear) the in-app off-site destination. Credentials are
 * encrypted at rest; the audit log records only the non-secret target. */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}
	// A3-M-27: the off-site destination is INSTANCE-WIDE state — every team's
	// backups egress to it. A team-scoped `settings.backup` capability is not
	// enough; redirecting it is a system-level action, so require a system admin.
	if (!(user.isSystemAdmin ?? false)) {
		return fail('Off-site backup configuration requires a system administrator', 403);
	}

	const body = await parseBody(event);
	const parsed = BodySchema.safeParse(body);
	if (!parsed.success) return fail('Invalid off-site configuration', 400);

	try {
		if ('clear' in parsed.data) {
			await clearOffsiteConfig(event.locals.db);
			await auditBestEffort(event.locals.db, {
				teamId: user.teamId,
				actorId: user.id,
				action: 'settings.backup.offsite_clear',
				resourceType: 'backup_offsite',
			});
		} else {
			await setOffsiteConfig(event.locals.db, parsed.data as OffsiteConfigInput);
			await auditBestEffort(event.locals.db, {
				teamId: user.teamId,
				actorId: user.id,
				action: 'settings.backup.offsite_set',
				resourceType: 'backup_offsite',
				metadata: { provider: parsed.data.provider },
			});
		}
		return ok(await getOffsiteStatus(event.locals.db));
	} catch (err) {
		// A3-M-27: a disallowed destination host (private/reserved/blocked) is a
		// client error, not a server fault — surface it as a 400 with a clear hint.
		if (err instanceof SsrfError) {
			return fail('Destination host is not allowed (blocked or private network).', 400);
		}
		logger.error('Failed to save off-site config', {
			error: err instanceof Error ? err.message : String(err),
		});
		return fail('Failed to save off-site configuration', 500);
	}
};
