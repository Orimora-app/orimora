import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { offsiteConfigSchema, testOffsiteConfig } from '#lib/server/services/backup-offsite.ts';

/** DR-15: validate off-site connectivity for the just-entered (unsaved) config
 * by listing the remote. Lets the operator confirm before saving. */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}
	// A3-M-27: this triggers an outbound connection to an operator-supplied host —
	// an instance-level action; gate it on system admin like the save endpoint.
	if (!(user.isSystemAdmin ?? false)) {
		return fail('Off-site backup configuration requires a system administrator', 403);
	}

	const parsed = offsiteConfigSchema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid off-site configuration', 400);

	const result = await testOffsiteConfig(parsed.data);
	return ok(result);
};
