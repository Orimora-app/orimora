import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import {
	getTeam,
	updateTeam,
	updateTeamPreferences,
	setTeamMfaEnforcement,
	getTeamPreferences,
	getHistoryVersionsKept,
	MIN_HISTORY_VERSIONS_KEPT,
	MAX_HISTORY_VERSIONS_KEPT,
	deleteTeam,
} from '#lib/server/services/teams.ts';
import { listCollections } from '#lib/server/services/collections.ts';
import { listTeamUsers } from '#lib/server/services/users.ts';
import { getTeamOwnerId } from '#lib/server/services/member-protection.ts';
import { z } from 'zod';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { hasStepUpFactor, stepUpSatisfied } from '#lib/server/auth/step-up.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { logger } from '#lib/server/logger.ts';

const UpdateTeamSchema = z.object({
	name: z.string().min(1, 'Team name is required').max(255),
	allowedDomains: z.string().max(1024).optional(),
	defaultCollectionId: z.union([z.string().uuid(), z.literal('')]).optional(),
});

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.team_edit')) {
		redirect(303, '/settings/members');
	}

	const teamId = locals.user.teamId;
	const [team, collectionList] = await Promise.all([
		getTeam(locals.db, teamId),
		listCollections(locals.db, teamId),
	]);

	if (!team) {
		redirect(303, '/home');
	}

	const prefs = getTeamPreferences(team.preferences);

	// OWN: only the protected owner sees the ownership-transfer control. Eligible
	// targets are the team's other system admins (the authoritative admin check
	// runs again server-side in transferTeamOwnership).
	const isOwner = (await getTeamOwnerId(locals.db, teamId)) === locals.user.id;
	let transferableAdmins: Array<{ id: string; name: string; email: string }> = [];
	if (isOwner) {
		const members = await listTeamUsers(locals.db, teamId, { includeEmail: true });
		transferableAdmins = members
			.filter(
				(memberUser) =>
					memberUser.id !== locals.user!.id && memberUser.systemGroup === 'Admins'
			)
			.map((memberUser) => ({
				id: memberUser.id,
				name: memberUser.name,
				email: memberUser.email ?? '',
			}));
	}

	return {
		team,
		collections: collectionList,
		brandColor: prefs.brandColor ?? null,
		logoUrl: prefs.logoUrl ?? null,
		historyVersionsKept: getHistoryVersionsKept(prefs),
		historyVersionsBounds: { min: MIN_HISTORY_VERSIONS_KEPT, max: MAX_HISTORY_VERSIONS_KEPT },
		isOwner,
		transferableAdmins,
	};
};

import { teams } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

const UpdatePreferencesSchema = z.object({
	historyVersionsKept: z.coerce
		.number()
		.int()
		.min(MIN_HISTORY_VERSIONS_KEPT)
		.max(MAX_HISTORY_VERSIONS_KEPT),
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UpdateBrandingSchema = z.object({
	brandColor: z
		.string()
		.regex(HEX_COLOR_RE, 'Must be a hex color like #1a73e8')
		.or(z.literal(''))
		.optional(),
});

const UpdateMfaEnforcementSchema = z.object({
	enforceMfa: z.union([z.literal('true'), z.literal('false')]).transform((v) => v === 'true'),
});

export const actions: Actions = {
	updateTeam: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) {
			return { teamError: 'Insufficient permissions' };
		}
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdateTeamSchema.safeParse(raw);
		if (!parsed.success) {
			return { teamError: parsed.error.issues[0]?.message ?? 'Invalid input' };
		}

		const domainsRaw = parsed.data.allowedDomains ?? '';
		const allowedDomains =
			domainsRaw
				.split(',')
				.map((d) => d.trim().toLowerCase())
				.filter(Boolean)
				.join(',') || null;

		const defaultRaw = parsed.data.defaultCollectionId;
		const defaultCollectionId =
			defaultRaw === undefined ? undefined : defaultRaw === '' ? null : defaultRaw;

		const updated = await updateTeam(locals.db, locals.user!.teamId!, {
			name: parsed.data.name,
			allowedDomains,
			defaultCollectionId,
		});
		if (!updated) {
			return {
				teamError:
					'Could not save workspace settings. Check the default collection is active.',
			};
		}
		return { teamSuccess: true };
	},

	/**
	 * Toggle team-enforced MFA (E-MFA). Sensitive — gated by step-up either way.
	 * Enabling additionally requires the admin to already hold a local strong
	 * factor (self-lockout guard): you must have your own second factor before
	 * requiring it of the team. SSO-exemption does not count here — the precondition
	 * is a real local factor so the admin is safe regardless of login method.
	 */
	updateMfaEnforcement: async (event) => {
		const { request, locals } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) {
			return { mfaError: 'Insufficient permissions' };
		}
		const formData = await request.formData();
		const parsed = UpdateMfaEnforcementSchema.safeParse(Object.fromEntries(formData.entries()));
		if (!parsed.success) {
			return { mfaError: 'Invalid input' };
		}

		const teamId = locals.user!.teamId!;
		const enabling = parsed.data.enforceMfa;

		if (enabling && !(await hasStepUpFactor(locals.db, locals.user!.id))) {
			return {
				mfaError:
					'Set up your own second factor (Settings → Security) before enforcing MFA for the team.',
			};
		}
		if (!(await stepUpSatisfied(event))) {
			return {
				mfaError: 'Please re-verify your identity to continue.',
				mfaStepUpRequired: true,
			};
		}

		await setTeamMfaEnforcement(locals.db, teamId, enabling);

		await logAuditEvent(locals.db, {
			teamId,
			actorId: locals.user!.id,
			action: enabling ? 'team.mfa_enforcement_enabled' : 'team.mfa_enforcement_disabled',
			resourceType: 'team',
			resourceId: teamId,
			ipAddress: event.getClientAddress(),
		}).catch(() => {});

		return { mfaSuccess: true, enforceMfa: enabling };
	},

	updatePreferences: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) {
			return { prefError: 'Insufficient permissions' };
		}
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdatePreferencesSchema.safeParse(raw);
		if (!parsed.success) {
			return { prefError: parsed.error.issues[0]?.message ?? 'Invalid value' };
		}

		const teamId = locals.user!.teamId!;
		await updateTeamPreferences(locals.db, teamId, {
			historyVersionsKept: parsed.data.historyVersionsKept,
		});

		return { prefSuccess: true };
	},

	updateBranding: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) {
			return { brandError: 'Insufficient permissions' };
		}
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdateBrandingSchema.safeParse(raw);
		if (!parsed.success) {
			return { brandError: parsed.error.issues[0]?.message ?? 'Invalid value' };
		}

		const teamId = locals.user!.teamId!;
		await updateTeamPreferences(locals.db, teamId, {
			brandColor: parsed.data.brandColor || null,
		});

		return { brandSuccess: true };
	},

	deleteTeam: async (event) => {
		const { request, locals } = event;
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'settings.team_edit')) {
			return { deleteTeamError: 'Insufficient permissions' };
		}

		const formData = await request.formData();
		const teamName = (formData.get('teamName') as string | null)?.trim();
		const teamId = locals.user!.teamId;
		const expectedName = teamId
			? ((await (async () => {
					const db = locals.db;
					const [row] = await db
						.select({ name: teams.name })
						.from(teams)
						.where(eq(teams.id, teamId))
						.limit(1);
					return row?.name ?? '';
				})()) as string)
			: '';

		if (teamName !== expectedName) {
			return { deleteTeamError: `Type the workspace name "${expectedName}" to confirm.` };
		}

		// D-4: step-up for the single most destructive workspace action. Mirrors
		// the MFA-enforcement gate — `stepUpSatisfied` is fail-open for callers
		// without a second factor (soft gate), so it never locks a factor-less
		// admin out of deleting their own workspace; admins WITH a factor must
		// re-verify.
		if (!(await stepUpSatisfied(event))) {
			return {
				deleteTeamError: 'Please re-verify your identity to continue.',
				deleteTeamStepUpRequired: true,
			};
		}

		// D-2: forensic record BEFORE the cascade. The team-scoped audit row is
		// intentionally cascade-deleted with the team (migration 0054 / GDPR
		// Art. 17), so the audit-export stream + this logger line are the
		// surviving forensic trail of who tore the workspace down.
		await logAuditEvent(locals.db, {
			teamId: teamId!,
			actorId: locals.user!.id,
			action: 'team.delete',
			resourceType: 'team',
			resourceId: teamId!,
			ipAddress: event.getClientAddress(),
		}).catch(() => {});
		logger.warn('Workspace permanently deleted', {
			teamId: teamId!,
			actorId: locals.user!.id,
		});

		const deleted = await deleteTeam(locals.db, teamId!);
		if (!deleted) {
			return { deleteTeamError: 'Failed to delete workspace. Please try again.' };
		}

		redirect(303, '/login');
	},
};
