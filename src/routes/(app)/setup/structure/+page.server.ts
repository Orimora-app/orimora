import { fail, redirect } from '@sveltejs/kit';
import { requirePageUser, logAuditFromEvent } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { bus } from '$lib/server/event-bus';
import { AccessDeniedError } from '$lib/server/services/access-control';
import { emitDocumentCreated } from '$lib/server/services/document-events';
import { mergeUserPreferences } from '$lib/server/services/users';
import {
	applyWorkspaceTemplates,
	isWorkspaceTemplateId,
	planWorkspaceTemplates,
	resolveTemplateLocale,
} from '$lib/server/services/workspace-templates';
import {
	WORKSPACE_TEMPLATE_IDS,
	WORKSPACE_TEMPLATE_LOCALES,
} from '$lib/server/workspace-templates/types';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	// The structures are team-wide collections; without the right to create
	// one there is nothing to choose here.
	if (!can(user, 'collection.create')) redirect(303, '/home');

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
		if (!can(user, 'collection.create')) return fail(403, { error: 'access' as const });

		const form = await request.formData();
		const templates = form.getAll('template').filter(isWorkspaceTemplateId);
		const startEmpty = form.has('skip');
		const language = form.get('language');
		if (!startEmpty && templates.length === 0) return fail(400, { error: 'none' as const });

		let openDocumentId: string | null = null;
		if (!startEmpty) {
			let result;
			try {
				result = await applyWorkspaceTemplates(locals.db, {
					teamId: user.teamId,
					userId: user.id,
					templates,
					locale: typeof language === 'string' && language ? language : locals.locale,
				});
			} catch (err) {
				if (err instanceof AccessDeniedError)
					return fail(403, { error: 'access' as const });
				throw err;
			}
			openDocumentId = result.openDocumentId;

			// Same side effects as creating each piece by hand: webhooks,
			// folder mirrors and the audit log see every new collection and page.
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
			}
		}

		await mergeUserPreferences(locals.db, user.id, user.teamId, { structureChosen: true });
		redirect(303, openDocumentId ? `/doc/${openDocumentId}` : '/home');
	},
};
