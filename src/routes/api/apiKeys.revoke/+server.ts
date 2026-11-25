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
import { revokeApiKey } from '#lib/server/services/api-keys.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	// F-10-008: capability gate — only users with developer.api_key may revoke
	// API keys. Pattern-consistent with apiKeys.create and webhook endpoints.
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'developer.api_key')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail('Invalid API key ID');

	const revoked = await revokeApiKey(event.locals.db, parsed.data.id, user.id, user.teamId);
	if (!revoked) return fail('API key not found', 404);

	// F-06-001: audit trail for API-key revocation.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'api_key.revoke',
		resourceType: 'api_key',
		resourceId: parsed.data.id,
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ id: parsed.data.id });
};
