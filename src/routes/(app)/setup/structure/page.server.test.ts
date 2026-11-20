/**
 * /setup/structure — the route-level decisions around the template service:
 * who may open the page, what an empty choice does, and that "start empty"
 * creates nothing but still ticks the setup step.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/policies', () => ({ can: vi.fn(() => true) }));
vi.mock('$lib/server/services/users', () => ({ mergeUserPreferences: vi.fn(async () => ({})) }));
vi.mock('$lib/server/services/workspace-templates', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('$lib/server/services/workspace-templates')>();
	return {
		...actual,
		applyWorkspaceTemplates: vi.fn(async () => ({
			createdCollections: [],
			createdDocuments: [],
			openDocumentId: 'doc-1',
		})),
	};
});

import { actions, load } from './+page.server';
import { can } from '$lib/server/policies';
import { mergeUserPreferences } from '$lib/server/services/users';
import { applyWorkspaceTemplates } from '$lib/server/services/workspace-templates';

const user = { id: 'user-1', teamId: 'team-1' };

function event(fields: [string, string][]) {
	const body = new FormData();
	for (const [key, value] of fields) body.append(key, value);
	return {
		locals: { user, db: {}, locale: 'de' },
		url: new URL('http://localhost/setup/structure'),
		request: new Request('http://localhost/setup/structure', { method: 'POST', body }),
	} as unknown as Parameters<NonNullable<typeof actions.default>>[0];
}

describe('/setup/structure', () => {
	beforeEach(() => {
		vi.mocked(can).mockReturnValue(true);
		vi.mocked(applyWorkspaceTemplates).mockClear();
		vi.mocked(mergeUserPreferences).mockClear();
	});

	it('lists each template with its collection names per language, defaulting to the interface language', async () => {
		const data = (await load(event([]) as unknown as Parameters<typeof load>[0])) as {
			defaultLanguage: string;
			templates: { id: string; collections: Record<string, string[]> }[];
		};

		expect(data.templates.map((t) => t.id)).toEqual(['brain', 'para', 'handbook']);
		expect(data.defaultLanguage).toBe('de');
		expect(data.templates[1]?.collections).toEqual({
			en: ['Projects', 'Areas', 'Resources'],
			de: ['Projekte', 'Bereiche', 'Ressourcen'],
		});
	});

	it('sends users without the right to create collections back home', async () => {
		vi.mocked(can).mockReturnValue(false);

		await expect(
			Promise.resolve().then(() => load(event([]) as unknown as Parameters<typeof load>[0]))
		).rejects.toMatchObject({ status: 303, location: '/home' });
	});

	it('rejects a submit without a choice and creates nothing', async () => {
		const result = await actions.default!(event([['template', 'kanban']]));

		expect(result).toMatchObject({ status: 400, data: { error: 'none' } });
		expect(applyWorkspaceTemplates).not.toHaveBeenCalled();
		expect(mergeUserPreferences).not.toHaveBeenCalled();
	});

	it('applies the chosen templates and opens the first new page', async () => {
		await expect(
			actions.default!(
				event([
					['template', 'brain'],
					['template', 'para'],
					['language', 'en'],
				])
			)
		).rejects.toMatchObject({ status: 303, location: '/doc/doc-1' });

		expect(applyWorkspaceTemplates).toHaveBeenCalledWith(
			{},
			{ teamId: 'team-1', userId: 'user-1', templates: ['brain', 'para'], locale: 'en' }
		);
		expect(mergeUserPreferences).toHaveBeenCalledWith({}, 'user-1', 'team-1', {
			structureChosen: true,
		});
	});

	it('creates nothing for "start empty" but still ticks the setup step', async () => {
		await expect(
			actions.default!(
				event([
					['template', 'brain'],
					['skip', '1'],
				])
			)
		).rejects.toMatchObject({ status: 303, location: '/home' });

		expect(applyWorkspaceTemplates).not.toHaveBeenCalled();
		expect(mergeUserPreferences).toHaveBeenCalledOnce();
	});
});
