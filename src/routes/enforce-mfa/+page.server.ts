import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { teams } from '#lib/server/db/schema/index.ts';
import { isMfaGateBlocking } from '#lib/server/services/mfa-enforcement.ts';
import type { PageServerLoad } from './$types';

/**
 * Mandatory-enrollment page for team-enforced MFA. Lives outside the (app) group
 * so it renders chrome-free and the (app) gate's redirect here cannot loop. This
 * route does its own auth check (the (app) layout does not run here).
 *
 * Only reachable while the user is actually gated — otherwise we bounce to /home
 * so a satisfied/exempt user never sees it.
 */
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(303, '/login?next=/enforce-mfa');
	if (!locals.user.teamId) redirect(303, '/onboarding');

	const [team] = await locals.db
		.select({ enforceMfa: teams.enforceMfa })
		.from(teams)
		.where(eq(teams.id, locals.user.teamId))
		.limit(1);

	const blocking =
		!!team?.enforceMfa &&
		(await isMfaGateBlocking(locals.db, {
			enforceMfa: true,
			userId: locals.user.id,
			authMethod: locals.session?.authMethod ?? null,
		}));

	if (!blocking) redirect(303, '/home');

	return { email: locals.user.email };
};
