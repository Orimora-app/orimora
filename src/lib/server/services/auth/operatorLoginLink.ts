/**
 * What the app does when a sign-in link issued by an operator
 * (`scripts/login-link.mjs`) is redeemed.
 *
 * Issuing happens outside the app, in a shell inside the container. The trace
 * is written here, at redemption, through the normal services: an audit entry
 * for the team and a notice the user sees after signing in, so a sign-in made
 * in their name does not go unnoticed.
 */
import { eq } from 'drizzle-orm';
import { users } from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { mergeUserPreferences } from '#lib/server/services/users.ts';

export async function recordOperatorLinkUse(
	db: DbOrTx,
	input: { userId: string; ipAddress?: string }
): Promise<void> {
	// Leaving a trace must never be the reason a rescue sign-in fails.
	try {
		await record(db, input);
	} catch (err) {
		logger.warn('Could not record the use of an operator sign-in link', {
			error: err,
			userId: input.userId,
		});
	}
}

async function record(db: DbOrTx, input: { userId: string; ipAddress?: string }): Promise<void> {
	const [user] = await db
		.select({ teamId: users.teamId })
		.from(users)
		.where(eq(users.id, input.userId))
		.limit(1);
	// The very first account has no team yet (it is created in onboarding);
	// there is no audit log to write to and nobody else to inform.
	if (!user?.teamId) return;

	await auditBestEffort(db, {
		teamId: user.teamId,
		actorId: input.userId,
		action: 'auth.operator_link_used',
		resourceType: 'user',
		resourceId: input.userId,
		ipAddress: input.ipAddress,
		severity: 'warning',
	});
	await mergeUserPreferences(db, input.userId, user.teamId, { operatorLoginNotice: true });
}
