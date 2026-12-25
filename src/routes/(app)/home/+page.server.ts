import type { PageServerLoad } from './$types';
import { listDocuments } from '#lib/server/services/document-queries.ts';
import { getRecentDocuments } from '#lib/server/services/views.ts';
import { getUserXP } from '#lib/server/gamification/gamification-engine.ts';
import { calculateStreak } from '#lib/server/gamification/gamification-config.ts';
import { getUserBadges } from '#lib/server/gamification/gamification-queries.ts';
import { getPersonalMaintenanceScore } from '#lib/server/services/maintenance-score.ts';
import { canViewMaintenanceOverview } from '#lib/server/services/maintenance-overview.ts';
import { getOpenRequiredDocuments } from '#lib/server/services/required-documents.ts';
import { capabilityUserFromLocals, requirePageUser } from '#lib/server/api-helpers.ts';
import { getGettingStartedSteps } from '#lib/server/services/getting-started.ts';
import { canApplyWorkspaceTemplates } from '#lib/server/services/workspace-templates.ts';
import { can } from '#lib/server/policies/index.ts';
import { listUserPasskeys } from '#lib/server/services/webauthn.ts';
import { getLowBackupCodeCount } from '#lib/server/services/mfa-recovery.ts';
import { teams, users } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

export const load: PageServerLoad = async ({ locals, url, parent }) => {
	const user = requirePageUser(locals, url);
	const teamId = user.teamId;

	// H-2: restrict the "recent documents" feed to documents the user may read —
	// documents in restricted collections the user lacks access to must not leak
	// into the home feed.
	const access = {
		userId: user.id,
		teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	};

	const [recentDocuments, recentlyViewed, requiredDocs, maintenance, seesOverview] =
		await Promise.all([
			listDocuments(locals.db, teamId, { recent: true, limit: 20, access }),
			getRecentDocuments(locals.db, user.id, teamId, 8, access),
			// Required reading is scoped by team / groups (Option A) — no role string.
			getOpenRequiredDocuments(locals.db, user.id, teamId, user.isSystemAdmin ?? false),
			// The user's own score (decision E8: private), independent of gamification.
			getPersonalMaintenanceScore(locals.db, user.id, teamId, new Date()),
			// The values above the person: for whoever sets the rules or manages a collection.
			canViewMaintenanceOverview(locals.db, {
				...access,
				seesTeam: can(capabilityUserFromLocals(locals), 'settings.maintenance'),
			}),
		]);

	let gamification: {
		xp: number;
		streak: number;
		badges: Array<{ id: string; name: string; emoji: string; earnedAt: Date }>;
	} | null = null;

	const [teamRow] = await locals.db
		.select({ gamificationEnabled: teams.gamificationEnabled, teamName: teams.name })
		.from(teams)
		.where(eq(teams.id, teamId));
	const [userRow] = await locals.db
		.select({ optOut: users.gamificationOptOut })
		.from(users)
		.where(eq(users.id, user.id));

	if (teamRow?.gamificationEnabled && !userRow?.optOut) {
		const [xp, streak, earnedBadges] = await Promise.all([
			getUserXP(locals.db, user.id, teamId),
			calculateStreak(locals.db, user.id, teamId),
			getUserBadges(locals.db, user.id),
		]);
		gamification = {
			xp,
			streak,
			badges: earnedBadges.map((b) => ({
				id: b.badgeId,
				name: b.name,
				emoji: b.emoji,
				earnedAt: b.earnedAt,
			})),
		};
	}

	// One-time welcome for freshly invited members (flag set by the invite
	// accept flow, cleared client-side on dismiss via /api/users.preferences).
	const showWelcome = user.preferences?.showWelcome === true;

	// A first document goes into the team's default collection, as everywhere
	// else. Without the right to create documents nothing is offered at all.
	const mayCreateDocument = can(user, 'document.create');
	const newDocumentCollectionId = mayCreateDocument
		? (await parent()).newDocumentCollectionId
		: null;
	const canCreateDocument =
		mayCreateDocument && (newDocumentCollectionId !== null || can(user, 'collection.create'));

	// Setup list for a workspace that is still being set up. Skipped entirely
	// once the user hid it, and dropped once nothing is left to do.
	const steps =
		user.preferences?.gettingStartedDismissed === true
			? []
			: await getGettingStartedSteps(locals.db, {
					userId: user.id,
					teamId,
					preferences: user.preferences,
					permissions: {
						canSetUpStructure: canApplyWorkspaceTemplates(user),
						canCreateDocument,
						canConfigureAi: can(user, 'settings.ai'),
						canConnect: can(user, 'developer.api_key') || can(user, 'developer.mcp'),
						canInvite: can(user, 'member.invite'),
					},
				});

	// Notices at the top of the page. The passkey hint is for someone who just
	// came in through a mailed link and has no passkey: until they add one,
	// their account depends on mail working.
	const operatorLoginNotice = user.preferences?.operatorLoginNotice === true;
	const passkeyHint =
		locals.session?.authMethod === 'magic_link' &&
		user.preferences?.passkeyHintDismissed !== true &&
		(await listUserPasskeys(locals.db, user.id)).length === 0;

	// A second factor someone else removed, and backup codes running out. The
	// count is only read while that notice is up, and the notice ends by itself
	// once the codes were replaced or MFA was switched off.
	const mfaResetNotice = {
		byAdmin: user.preferences?.mfaAdminResetNotice === true,
		byOperator: user.preferences?.mfaOperatorResetNotice === true,
	};
	const backupCodesLow =
		user.preferences?.backupCodesLowNotice === true
			? await getLowBackupCodeCount(locals.db, user.id)
			: null;

	return {
		user,
		operatorLoginNotice,
		mfaResetNotice,
		backupCodesLow,
		passkeyHint,
		gettingStarted: steps.some((step) => !step.done) ? steps : null,
		firstCollectionId: newDocumentCollectionId,
		recentDocuments,
		recentlyViewed,
		gamification,
		maintenance,
		maintenanceOverviewHref: seesOverview ? '/maintenance' : null,
		requiredDocs,
		showWelcome,
		teamName: teamRow?.teamName ?? '',
	};
};
