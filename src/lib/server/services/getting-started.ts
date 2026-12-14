/**
 * Getting-started checklist for the home page.
 *
 * A new workspace is empty and most of what makes Orimora useful sits in the
 * settings (AI provider, passkey, MCP access, appearance, members), plus an
 * optional starter structure. The
 * checklist points at those places and ticks a step off from real state, so
 * it never asks the user to confirm something the system can see itself.
 *
 * Steps a user is not allowed to act on are left out: a member without the
 * `settings.ai` capability is not told to configure a provider.
 */
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import {
	apiKeys,
	documents,
	invitations,
	oauthConsents,
	teamLlmConfigs,
	users,
	webauthnCredentials,
} from '#lib/server/db/schema/index.ts';
import { usablePasskeyPredicate } from '#lib/server/services/webauthn.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

export const GETTING_STARTED_STEP_IDS = [
	'structure',
	'document',
	'ai',
	'passkey',
	'connect',
	'appearance',
	'invite',
	'tour',
] as const;

export type GettingStartedStepId = (typeof GETTING_STARTED_STEP_IDS)[number];

export interface GettingStartedStep {
	id: GettingStartedStepId;
	done: boolean;
}

/** What the acting user may set up; decides which steps are offered at all. */
export interface GettingStartedPermissions {
	/** May apply a starter structure (team admin with the create rights). */
	canSetUpStructure: boolean;
	/** May create a document and has, or can make, a collection to put it in. */
	canCreateDocument: boolean;
	canConfigureAi: boolean;
	canConnect: boolean;
	canInvite: boolean;
}

/** Observed state behind each step. */
export interface GettingStartedFacts {
	hasStructureChoice: boolean;
	hasDocument: boolean;
	hasAiProvider: boolean;
	hasPasskey: boolean;
	hasConnection: boolean;
	hasAppearanceChoice: boolean;
	hasTeammates: boolean;
	hasSeenTour: boolean;
}

export interface GettingStartedInput {
	userId: string;
	teamId: string;
	preferences: Record<string, unknown> | null | undefined;
	permissions: GettingStartedPermissions;
}

/** Preference keys that show the user picked a look instead of the defaults. */
const APPEARANCE_PREFERENCE_KEYS = ['theme', 'palette', 'fontPreset'] as const;

/**
 * Orders the steps and drops the ones the user cannot act on.
 * Pure, so the selection rules stay under unit test without a database.
 */
export function buildGettingStartedSteps(
	facts: GettingStartedFacts,
	permissions: GettingStartedPermissions
): GettingStartedStep[] {
	const offered: Record<GettingStartedStepId, { show: boolean; done: boolean }> = {
		structure: { show: permissions.canSetUpStructure, done: facts.hasStructureChoice },
		document: { show: permissions.canCreateDocument, done: facts.hasDocument },
		ai: { show: permissions.canConfigureAi, done: facts.hasAiProvider },
		passkey: { show: true, done: facts.hasPasskey },
		connect: { show: permissions.canConnect, done: facts.hasConnection },
		appearance: { show: true, done: facts.hasAppearanceChoice },
		invite: { show: permissions.canInvite, done: facts.hasTeammates },
		tour: { show: true, done: facts.hasSeenTour },
	};
	return GETTING_STARTED_STEP_IDS.filter((id) => offered[id].show).map((id) => ({
		id,
		done: offered[id].done,
	}));
}

/** Whether the user picked a theme, palette or font preset. */
export function hasAppearanceChoice(
	preferences: Record<string, unknown> | null | undefined
): boolean {
	if (!preferences) return false;
	return APPEARANCE_PREFERENCE_KEYS.some((key) => typeof preferences[key] === 'string');
}

async function exists(query: PromiseLike<unknown[]>): Promise<boolean> {
	return (await query).length > 0;
}

/**
 * Loads the checklist for one user. Every lookup is an existence probe scoped
 * to the user's team, so the cost stays flat however large the workspace is.
 */
export async function getGettingStartedSteps(
	db: DbOrTx,
	input: GettingStartedInput
): Promise<GettingStartedStep[]> {
	const { userId, teamId, permissions } = input;
	const one = sql<number>`1`;

	const [
		hasDocument,
		hasAiProvider,
		hasPasskey,
		hasApiKey,
		hasOauthClient,
		hasMember,
		hasInvite,
	] = await Promise.all([
		exists(
			db
				.select({ one })
				.from(documents)
				.where(
					and(
						eq(documents.teamId, teamId),
						eq(documents.createdById, userId),
						isNull(documents.deletedAt)
					)
				)
				.limit(1)
		),
		permissions.canConfigureAi
			? exists(
					db
						.select({ one })
						.from(teamLlmConfigs)
						.where(
							and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'text'))
						)
						.limit(1)
				)
			: false,
		exists(
			db
				.select({ one })
				.from(webauthnCredentials)
				.where(and(eq(webauthnCredentials.userId, userId), usablePasskeyPredicate()))
				.limit(1)
		),
		permissions.canConnect
			? exists(
					db
						.select({ one })
						.from(apiKeys)
						.where(
							and(
								eq(apiKeys.teamId, teamId),
								eq(apiKeys.userId, userId),
								isNull(apiKeys.revokedAt)
							)
						)
						.limit(1)
				)
			: false,
		permissions.canConnect
			? exists(
					db
						.select({ one })
						.from(oauthConsents)
						.where(eq(oauthConsents.userId, userId))
						.limit(1)
				)
			: false,
		permissions.canInvite
			? exists(
					db
						.select({ one })
						.from(users)
						.where(and(eq(users.teamId, teamId), ne(users.id, userId)))
						.limit(1)
				)
			: false,
		permissions.canInvite
			? exists(
					db
						.select({ one })
						.from(invitations)
						.where(eq(invitations.teamId, teamId))
						.limit(1)
				)
			: false,
	]);

	return buildGettingStartedSteps(
		{
			// Set by the structure page, also when the user chose to start empty.
			hasStructureChoice: input.preferences?.structureChosen === true,
			hasDocument,
			hasAiProvider,
			hasPasskey,
			hasConnection: hasApiKey || hasOauthClient,
			hasAppearanceChoice: hasAppearanceChoice(input.preferences),
			hasTeammates: hasMember || hasInvite,
			hasSeenTour: input.preferences?.tourSeen === true,
		},
		permissions
	);
}
