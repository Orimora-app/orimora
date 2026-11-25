import { fail, redirect } from '@sveltejs/kit';
import { requirePageUser, logAuditFromEvent, toServiceActor } from '#lib/server/api-helpers.ts';
import { bus } from '#lib/server/event-bus.ts';
import { AccessDeniedError } from '#lib/server/services/access-control.ts';
import { emitDocumentCreated } from '#lib/server/services/document-events.ts';
import { mergeUserPreferences } from '#lib/server/services/users.ts';
import {
	applyWorkspaceTemplates,
	canApplyWorkspaceTemplates,
	isWorkspaceTemplateId,
	planWorkspaceTemplates,
	resolveTemplateLocale,
} from '#lib/server/services/workspace-templates.ts';
import {
	WORKSPACE_TEMPLATE_IDS,
	WORKSPACE_TEMPLATE_LOCALES,
} from '#lib/server/workspace-templates/types.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	// The structures are collections for the whole team, so only a team admin
	// gets to choose one.
	if (!canApplyWorkspaceTemplates(user)) redirect(303, '/home');

	return {
		// The content language is a choice of its own: a team may write in
		// German while one member runs the interface in English.
		languages: [...WORKSPACE_TEMPLATE_LOCALES],
		defaultLanguage: resolveTemplateLocale(locals.locale),
		templates: WORKSPACE_TEMPLATE_IDS.map((id) => ({
			id,
			collections: Object.fromEntries(
				WORKSPACE_TEMPLATE_LOCALES.map((language) => [
					language,
					planWorkspaceTemplates([id], language).map((c) => c.name),
				])
			) as Record<(typeof WORKSPACE_TEMPLATE_LOCALES)[number], string[]>,
		})),
	};
};

export const actions: Actions = {
	default: async (event) => {
		const { locals, url, request } = event;
		const user = requirePageUser(locals, url);
		if (!canApplyWorkspaceTemplates(user)) return fail(403, { error: 'access' as const });

		const form = await request.formData();
		const templates = form.getAll('template').filter(isWorkspaceTemplateId);
		const startEmpty = form.has('skip');
		const language = form.get('language');
		if (!startEmpty && templates.length === 0) return fail(400, { error: 'none' as const });

		let openDocumentId: string | null = null;
		if (!startEmpty) {
			let result;
			try {
				result = await applyWorkspaceTemplates(locals.db, toServiceActor(event), {
					templates,
					locale: typeof language === 'string' && language ? language : locals.locale,
				});
			} catch (err) {
				if (err instanceof AccessDeniedError)
					return fail(403, { error: 'access' as const });
				throw err;
			}
			openDocumentId = result.openDocumentId;
			// The structure is committed at this point; tick the step before the
			// side effects so a failing one cannot leave it open.
			await mergeUserPreferences(locals.db, user.id, user.teamId, { structureChosen: true });

			// Same side effects as creating each piece by hand: webhooks, folder
			// mirrors and one audit entry per new collection and page.
			for (const collection of result.createdCollections) {
				bus.emit({
					type: 'collection.created',
					db: locals.db,
					teamId: user.teamId,
					actorId: user.id,
					modelId: collection.id,
					model: {
						id: collection.id,
						name: collection.name,
						teamId: user.teamId,
						createdById: user.id,
						createdAt:
							collection.createdAt?.toISOString?.() ?? new Date().toISOString(),
					},
				});
				await logAuditFromEvent(event, {
					action: 'collection.create',
					resourceType: 'collection',
					resourceId: collection.id,
					metadata: { name: collection.name, source: 'workspace-template', templates },
				});
			}
			for (const doc of result.createdDocuments) {
				emitDocumentCreated(locals.db, user.teamId, user.id, doc);
				await logAuditFromEvent(event, {
					action: 'document.create',
					resourceType: 'document',
					resourceId: doc.id,
					metadata: { title: doc.title, source: 'workspace-template' },
				});
			}
		} else {
			await mergeUserPreferences(locals.db, user.id, user.teamId, { structureChosen: true });
		}
		redirect(303, openDocumentId ? `/doc/${openDocumentId}` : '/home');
	},
};
