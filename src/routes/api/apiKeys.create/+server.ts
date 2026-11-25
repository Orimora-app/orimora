import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	capabilityUserFromLocals,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { createApiKey } from '#lib/server/services/api-keys.ts';
import { API_KEY_SCOPES } from '#lib/server/db/schema/index.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';

const Schema = z.object({
	name: z.string().min(1).max(100),
	scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	// F-10-007: capability gate — only users with developer.api_key may create
	// API keys. This matches the webhook pattern (developer.webhook) and closes
	// the missing privilege-escalation check: without this gate, any
	// authenticated member (including read-only viewers) could create keys.
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'developer.api_key')) return fail('Insufficient permissions', 403);

	// E2.6: creating a long-lived credential requires a recent step-up (interactive
	// sessions with a factor); API-key callers + no-factor users pass through.
	await requireStepUp(event);

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const key = await createApiKey(
		event.locals.db,
		user.id,
		user.teamId,
		parsed.data.name,
		parsed.data.scopes
	);

	// F-06-001: audit trail for API-key creation. Long-lived credential with broad
	// data-access scope — insider-threat detection signal. Token value MUST NOT be
	// stored in the audit log (only the prefix, which is non-sensitive).
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'api_key.create',
		resourceType: 'api_key',
		resourceId: key.id,
		metadata: { name: key.name, scopes: key.scopes, keyPrefix: key.keyPrefix },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok(
		{
			id: key.id,
			token: key.token,
			name: key.name,
			keyPrefix: key.keyPrefix,
			scopes: key.scopes,
		},
		201
	);
};
