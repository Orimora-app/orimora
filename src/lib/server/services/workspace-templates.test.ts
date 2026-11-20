import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { collections, documents } from '$lib/server/db/schema';
import type { User } from '$lib/server/db/schema';
import { WORKSPACE_TEMPLATE_IDS } from '$lib/server/workspace-templates/types';
import { de } from '$lib/server/workspace-templates/de';
import { en } from '$lib/server/workspace-templates/en';
import {
	applyWorkspaceTemplates,
	isWorkspaceTemplateId,
	planWorkspaceTemplates,
} from './workspace-templates';
import { getBrainCollections } from './teams';

function allText(plan: ReturnType<typeof planWorkspaceTemplates>): string {
	const walk = (docs: (typeof plan)[number]['documents']): string =>
		docs.map((d) => `${d.title}\n${d.markdown}\n${walk(d.children ?? [])}`).join('\n');
	return plan.map((c) => `${c.name}\n${c.description}\n${walk(c.documents)}`).join('\n');
}

describe('workspace-templates — planWorkspaceTemplates', () => {
	it('should plan three flat collections for the brain alone', () => {
		const plan = planWorkspaceTemplates(['brain'], 'en');

		expect(plan.map((c) => c.name)).toEqual(['Brain', 'Inbox', 'Journal']);
		expect(plan.find((c) => c.name === 'Inbox')?.role).toBe('inbox');
		expect(plan.find((c) => c.name === 'Journal')?.role).toBe('journal');
		const brainDocs = plan[0]?.documents.map((d) => d.title);
		expect(brainDocs).toEqual(['README', 'Decisions', 'People', 'Projects', 'Reading']);
	});

	it('should drop the brain projects hub and describe PARA when both are chosen', () => {
		const plan = planWorkspaceTemplates(['para', 'brain'], 'en');
		const brain = plan.find((c) => c.name === 'Brain');
		const readme = brain?.documents.find((d) => d.title === 'README');

		expect(brain?.documents.map((d) => d.title)).not.toContain('Projects');
		expect(readme?.markdown).toContain('Collections `Projects`, `Areas`, `Resources`');
		expect(plan.map((c) => c.name)).toEqual([
			'Brain',
			'Inbox',
			'Journal',
			'Projects',
			'Areas',
			'Resources',
		]);
	});

	it('should use German names for a German locale and English for unknown ones', () => {
		expect(planWorkspaceTemplates(['para'], 'de-DE').map((c) => c.name)).toEqual([
			'Projekte',
			'Bereiche',
			'Ressourcen',
		]);
		expect(planWorkspaceTemplates(['para'], 'fr')[0]?.name).toBe('Projects');
	});

	it('should keep both locales structurally identical and free of em-dashes', () => {
		for (const id of WORKSPACE_TEMPLATE_IDS) {
			for (const combo of [[id], [...WORKSPACE_TEMPLATE_IDS]] as const) {
				const selection = new Set(combo);
				const shape = (c: ReturnType<(typeof en)[typeof id]>) =>
					c.map((col) => [
						col.role ?? null,
						col.documents.map((d) => d.children?.length ?? 0),
					]);
				expect(shape(de[id](selection))).toEqual(shape(en[id](selection)));
			}
		}
		const everything = [...WORKSPACE_TEMPLATE_IDS];
		expect(allText(planWorkspaceTemplates(everything, 'en'))).not.toContain('—');
		expect(allText(planWorkspaceTemplates(everything, 'de'))).not.toContain('—');
	});

	it('should recognise only known template ids', () => {
		expect(isWorkspaceTemplateId('brain')).toBe(true);
		expect(isWorkspaceTemplateId('kanban')).toBe(false);
		expect(isWorkspaceTemplateId(undefined)).toBe(false);
	});
});

describe('workspace-templates — applyWorkspaceTemplates (Integration)', () => {
	// The transaction spans the whole file, so rows accumulate from test to test.
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('workspace-templates-' + Date.now(), getDb());
		user = seeded.user;
		teamId = seeded.team.id;
	});

	const apply = (templates: Parameters<typeof planWorkspaceTemplates>[0], locale = 'en') =>
		applyWorkspaceTemplates(getDb(), { teamId, userId: user.id, templates, locale });

	async function collectionByName(name: string) {
		const [row] = await getDb()
			.select()
			.from(collections)
			.where(and(eq(collections.teamId, teamId), eq(collections.name, name)));
		return row;
	}

	it('should create the PARA collections with a nested example project', async () => {
		const result = await apply(['para']);

		expect(result.createdCollections.map((c) => c.name)).toEqual([
			'Projects',
			'Areas',
			'Resources',
		]);
		const project = result.createdDocuments.find((d) => d.title === 'Example project');
		const notes = result.createdDocuments.find((d) => d.title === 'Notes');
		expect(notes?.parentDocumentId).toBe(project?.id);
		expect(notes?.collectionId).toBe(project?.collectionId);
		expect(result.openDocumentId).toBe(project?.id);
	});

	it('should store the body as editor content with searchable text', async () => {
		const [guide] = await getDb()
			.select()
			.from(documents)
			.where(
				and(
					eq(documents.teamId, teamId),
					eq(documents.title, 'How this filing works (PARA)')
				)
			);

		expect((guide?.content as { type?: string } | null)?.type).toBe('doc');
		expect(guide?.text).toContain('built-in archive');
	});

	it('should add nothing when the same template is applied again', async () => {
		const result = await apply(['para']);

		expect(result.createdCollections).toEqual([]);
		expect(result.createdDocuments).toEqual([]);
		expect(result.openDocumentId).toBeNull();
	});

	it('should not recreate a page whose subtree the user changed', async () => {
		const project = await getDb()
			.select()
			.from(documents)
			.where(and(eq(documents.teamId, teamId), eq(documents.title, 'Notes')));
		await getDb()
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, project[0]!.id));

		const result = await apply(['para']);

		expect(result.createdDocuments).toEqual([]);
	});

	it('should pin inbox and journal for the brain and reuse a same-named collection', async () => {
		const result = await apply(['brain', 'para']);
		const inbox = await collectionByName('Inbox');
		const journal = await collectionByName('Journal');

		expect(result.createdCollections.map((c) => c.name)).toEqual(['Brain', 'Inbox', 'Journal']);
		expect(await getBrainCollections(getDb(), teamId)).toEqual({
			inboxCollectionId: inbox?.id,
			journalCollectionId: journal?.id,
		});
		const projects = await getDb()
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.teamId, teamId),
					eq(collections.name, 'Projects'),
					isNull(collections.deletedAt)
				)
			);
		expect(projects).toHaveLength(1);
	});

	it('should leave an existing pin alone', async () => {
		const before = await getBrainCollections(getDb(), teamId);

		await apply(['brain'], 'de');

		expect(await getBrainCollections(getDb(), teamId)).toEqual(before);
	});
});
