import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { listVisibleTags, createTag, updateTag, deleteTag } from '$lib/server/services/tags';
import { mapAccessDeniedError, toServiceActor } from '$lib/server/api-helpers';
import { z } from 'zod';
import { TAG_COLOR_PRESETS } from '$lib/utils/tag-presets';

const tagHexColor = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/, 'Color must be #RRGGBB')
	.transform((s) => s.toLowerCase());

const CreateSchema = z.object({
	name: z.string().min(1).max(50).trim(),
	color: tagHexColor,
});

const UpdateSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(50).trim(),
	color: tagHexColor,
});

const DeleteSchema = z.object({
	id: z.string().uuid(),
});

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	// F-03-033: settings/tags is the team-wide tag-management surface.
	// Users with `tag.manage_permissions` see the full set (including
	// restricted) inside `listVisibleTags`; everyone else only sees
	// tags they hold an ACL grant for (or that are unrestricted) —
	// you can't manage what you can't see.
	const actor = {
		userId: locals.user.id,
		teamId: locals.user.teamId,
		isSystemAdmin: locals.user.isSystemAdmin ?? false,
		capabilities: locals.capabilities ?? new Set(),
	};
	const tags = await listVisibleTags(locals.db, actor);
	return { tags };
};

export const actions: Actions = {
	create: async (event) => {
		if (!event.locals.user?.teamId) return { error: 'Unauthorized' };

		const formData = await event.request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = CreateSchema.safeParse(raw);
		if (!parsed.success)
			return { error: parsed.error.issues[0]?.message ?? 'Validation error' };

		const randomColor =
			TAG_COLOR_PRESETS[Math.floor(Math.random() * TAG_COLOR_PRESETS.length)] ??
			TAG_COLOR_PRESETS[0];

		try {
			const tag = await createTag(
				event.locals.db,
				toServiceActor(event),
				parsed.data.name,
				parsed.data.color ?? randomColor
			);
			if (!tag) return { error: 'Could not create tag' };
			return { success: true, action: 'create' };
		} catch (err) {
			const denied = mapAccessDeniedError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	update: async (event) => {
		if (!event.locals.user?.teamId) return { error: 'Unauthorized' };

		const formData = await event.request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdateSchema.safeParse(raw);
		if (!parsed.success)
			return { error: parsed.error.issues[0]?.message ?? 'Validation error' };

		try {
			const result = await updateTag(event.locals.db, toServiceActor(event), parsed.data.id, {
				name: parsed.data.name,
				color: parsed.data.color,
			});
			if (result === 'duplicate') return { error: 'A tag with this name already exists' };
			return { success: true, action: 'update' };
		} catch (err) {
			const denied = mapAccessDeniedError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},

	delete: async (event) => {
		if (!event.locals.user?.teamId) return { error: 'Unauthorized' };

		const formData = await event.request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = DeleteSchema.safeParse(raw);
		if (!parsed.success)
			return { error: parsed.error.issues[0]?.message ?? 'Validation error' };

		try {
			await deleteTag(event.locals.db, toServiceActor(event), parsed.data.id);
			return { success: true, action: 'delete' };
		} catch (err) {
			const denied = mapAccessDeniedError(err, event);
			if (denied) return { error: denied.message };
			throw err;
		}
	},
};
