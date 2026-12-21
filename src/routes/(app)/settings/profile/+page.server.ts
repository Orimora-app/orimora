import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { mergeUserPreferences, updateUser } from '#lib/server/services/users.ts';
import { setUserGamificationOptOut } from '#lib/server/gamification/gamification-admin.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { SUPPORTED_LOCALES, LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '#lib/i18n-config.ts';
import {
	getUserStorageStatus,
	getTeamStorageStatus,
	formatBytes,
} from '#lib/server/services/storage-quota.ts';

const UpdateProfileSchema = z.object({
	name: z.string().min(1, 'Name is required').max(255),
	timezone: z.string().max(64).optional(),
	locale: z.enum(SUPPORTED_LOCALES).optional(),
});

const AppearanceSchema = z.object({
	theme: z.enum(['light', 'dark', 'system']),
});

const EditorPrefsFormSchema = z.object({
	editorBlockFocusHighlight: z.enum(['true', 'false']),
});

const LayoutPrefsFormSchema = z.object({
	nestedDocsPosition: z.enum(['top', 'bottom']),
	resumeLastDocument: z.enum(['true', 'false']),
});

function themeFromPreferences(preferences: unknown): 'light' | 'dark' | 'system' {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences))
		return 'system';
	const t = (preferences as Record<string, unknown>).theme;
	if (t === 'light' || t === 'dark' || t === 'system') return t;
	return 'system';
}

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const userId = locals.user.id;
	const teamId = locals.user.teamId;

	// Fetch extra fields not in SessionUser (pendingEmail for email-change UI)
	const [[extra], userStorageStatus, teamStorageStatus] = await Promise.all([
		locals.db
			.select({ pendingEmail: users.pendingEmail })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1),
		getUserStorageStatus(locals.db, userId),
		getTeamStorageStatus(locals.db, teamId),
	]);

	return {
		user: { ...locals.user, pendingEmail: extra?.pendingEmail ?? null },
		themePreference: themeFromPreferences(locals.user.preferences),
		storageStatus: {
			user: {
				usedBytes: userStorageStatus.usedBytes,
				usedFormatted: formatBytes(userStorageStatus.usedBytes),
				softLimitBytes: userStorageStatus.softLimitBytes,
				softLimitFormatted: userStorageStatus.softLimitBytes
					? formatBytes(userStorageStatus.softLimitBytes)
					: null,
				percent: userStorageStatus.percent,
				state: userStorageStatus.state,
				noticeActive: userStorageStatus.noticeAcknowledged,
			},
			team: {
				usedBytes: teamStorageStatus.usedBytes,
				usedFormatted: formatBytes(teamStorageStatus.usedBytes),
				quotaBytes: teamStorageStatus.quotaBytes,
				quotaFormatted: formatBytes(teamStorageStatus.quotaBytes),
				percent: teamStorageStatus.percent,
				state: teamStorageStatus.state,
			},
		},
	};
};

export const actions: Actions = {
	updateProfile: async ({ request, locals, cookies }) => {
		const previousLocale = locals.user!.locale ?? 'en';
		const formData = await request.formData();
		const raw = {
			name: formData.get('name'),
			timezone: formData.get('timezone') ?? undefined,
			locale: formData.get('locale') ?? undefined,
		};
		const parsed = UpdateProfileSchema.safeParse(raw);
		if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message };

		const updated = await updateUser(
			locals.db,
			locals.user!.id,
			locals.user!.teamId!,
			parsed.data
		);
		if (!updated) return { success: false, error: 'Could not update profile' };

		locals.user = {
			...locals.user!,
			name: updated.name,
			timezone: updated.timezone,
			locale: updated.locale,
		};

		const newLocale = updated.locale ?? 'en';
		const localeChanged = newLocale !== previousLocale;

		if (newLocale) {
			cookies.set(LOCALE_COOKIE_NAME, newLocale, LOCALE_COOKIE_OPTIONS);
		}

		return { success: true, localeChanged };
	},

	toggleGamificationOptOut: async ({ request, locals }) => {
		const formData = await request.formData();
		const optOut = formData.get('optOut') === 'true';
		await setUserGamificationOptOut(locals.db, locals.user!.id, optOut);
		locals.user = { ...locals.user!, gamificationOptOut: optOut };
		return { gamificationSuccess: true };
	},

	updateAppearance: async ({ request, locals }) => {
		const formData = await request.formData();
		const raw = { theme: formData.get('theme') };
		const parsed = AppearanceSchema.safeParse(raw);
		if (!parsed.success) {
			return { appearanceError: parsed.error.issues[0]?.message ?? 'Invalid theme' };
		}
		const updated = await mergeUserPreferences(
			locals.db,
			locals.user!.id,
			locals.user!.teamId!,
			{
				theme: parsed.data.theme,
			}
		);
		if (!updated) return { appearanceError: 'Could not save appearance settings' };
		locals.user = { ...locals.user!, preferences: updated.preferences };
		return { appearanceSuccess: true };
	},

	updateEditorPreferences: async ({ request, locals }) => {
		const formData = await request.formData();
		const parsed = EditorPrefsFormSchema.safeParse({
			editorBlockFocusHighlight: formData.get('editorBlockFocusHighlight'),
		});
		if (!parsed.success) {
			return {
				editorPrefsError: parsed.error.issues[0]?.message ?? 'Invalid editor preference',
			};
		}
		const editorBlockFocusHighlight = parsed.data.editorBlockFocusHighlight === 'true';
		const updated = await mergeUserPreferences(
			locals.db,
			locals.user!.id,
			locals.user!.teamId!,
			{
				editorBlockFocusHighlight,
			}
		);
		if (!updated) return { editorPrefsError: 'Could not save editor settings' };
		locals.user = { ...locals.user!, preferences: updated.preferences };
		return { editorPrefsSuccess: true };
	},

	updateLayoutPreferences: async ({ request, locals }) => {
		const formData = await request.formData();
		const parsed = LayoutPrefsFormSchema.safeParse({
			nestedDocsPosition: formData.get('nestedDocsPosition'),
			resumeLastDocument: formData.get('resumeLastDocument'),
		});
		if (!parsed.success) {
			return {
				layoutPrefsError: parsed.error.issues[0]?.message ?? 'Invalid layout preference',
			};
		}
		const updated = await mergeUserPreferences(
			locals.db,
			locals.user!.id,
			locals.user!.teamId!,
			{
				nestedDocsPosition: parsed.data.nestedDocsPosition,
				resumeLastDocument: parsed.data.resumeLastDocument === 'true',
			}
		);
		if (!updated) return { layoutPrefsError: 'Could not save layout settings' };
		locals.user = { ...locals.user!, preferences: updated.preferences };
		return { layoutPrefsSuccess: true };
	},
};
