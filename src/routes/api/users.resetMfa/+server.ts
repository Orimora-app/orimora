import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { users } from '$lib/server/db/schema';
import { adminResetMfa } from '$lib/server/services/mfa';
import { logAuditEvent } from '$lib/server/services/audit';
import { requireStepUp } from '$lib/server/auth/step-up';

const schema = z.object({ userId: z.string().uuid() });

/**
 * Admin MFA reset (E2.5) — lockout recovery when a member lost their authenticator
 * AND their backup codes. Team-scoped + member-management gated; audited
 * (`mfa.admin_reset`). After reset the member can sign in with just the magic
 * link and re-enroll.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.suspend')) return fail('Insufficient permissions', 403);

	// E2.6: stripping another user's MFA requires a recent step-up.
	await requireStepUp(event);

	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// Only members of the admin's own team may be reset.
	const [target] = await event.locals.db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, parsed.data.userId), eq(users.teamId, user.teamId)))
		.limit(1);
	if (!target) return fail('User not found', 404);

	await adminResetMfa(event.locals.db, target.id);

	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'mfa.admin_reset',
		resourceType: 'user',
		resourceId: target.id,
		severity: 'warning',
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ reset: true });
};
