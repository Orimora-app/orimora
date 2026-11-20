/**
 * Starter structures for a workspace: "AI second brain", "PARA filing" and
 * "team handbook". Applying one creates its collections and documents; several
 * can be applied together, and the content adapts to the combination (the
 * brain README then describes the PARA collections instead of duplicating a
 * projects hub).
 *
 * Applying is repeatable: an existing collection with the same name is reused
 * and a document whose title already exists at the same place is left alone,
 * so a second run adds only what is missing.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { collections, documents } from '$lib/server/db/schema';
import type { DbOrTx } from '$lib/server/db';
import { markdownToTiptapJson } from '$lib/utils/markdown';
import { de } from '$lib/server/workspace-templates/de';
import { en } from '$lib/server/workspace-templates/en';
import {
	WORKSPACE_TEMPLATE_IDS,
	WORKSPACE_TEMPLATE_LOCALES,
	type TemplateCollection,
	type TemplateDocument,
	type WorkspaceTemplateContent,
	type WorkspaceTemplateId,
	type WorkspaceTemplateLocale,
} from '$lib/server/workspace-templates/types';
import { assertCollectionWritableFor } from './collection-write-guard';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { getBrainCollections, setBrainCollections } from './teams';

const CONTENT: Record<WorkspaceTemplateLocale, WorkspaceTemplateContent> = { en, de };

export interface ApplyWorkspaceTemplatesInput {
	teamId: string;
	userId: string;
	templates: readonly WorkspaceTemplateId[];
	/** Language of the created content; anything unknown falls back to English. */
	locale: string;
}

type CollectionRow = typeof collections.$inferSelect;
type DocumentRow = typeof documents.$inferSelect;

export interface ApplyWorkspaceTemplatesResult {
	/** Collections this run created (reused ones are not listed). */
	createdCollections: CollectionRow[];
	/** Documents this run created, parents before their children. */
	createdDocuments: DocumentRow[];
	/** A good first page to show, when the run produced one. */
	openDocumentId: string | null;
}

export function isWorkspaceTemplateId(value: unknown): value is WorkspaceTemplateId {
	return (WORKSPACE_TEMPLATE_IDS as readonly unknown[]).includes(value);
}

/** Maps any locale tag to a language the templates exist in (English otherwise). */
export function resolveTemplateLocale(locale: string): WorkspaceTemplateLocale {
	const base = locale.toLowerCase().split('-')[0];
	return WORKSPACE_TEMPLATE_LOCALES.find((l) => l === base) ?? 'en';
}

/**
 * The collections to create for a selection, in template order. Two templates
 * that name the same collection share it: their documents are merged.
 */
export function planWorkspaceTemplates(
	templates: readonly WorkspaceTemplateId[],
	locale: string
): TemplateCollection[] {
	const selection = new Set(templates);
	const content = CONTENT[resolveTemplateLocale(locale)];
	const byName = new Map<string, TemplateCollection>();
	for (const id of WORKSPACE_TEMPLATE_IDS) {
		if (!selection.has(id)) continue;
		for (const collection of content[id](selection)) {
			const key = collection.name.toLowerCase();
			const seen = byName.get(key);
			if (seen) {
				seen.documents = [...seen.documents, ...collection.documents];
				seen.role ??= collection.role;
			} else {
				byName.set(key, { ...collection, documents: [...collection.documents] });
			}
		}
	}
	return [...byName.values()];
}

async function findActiveCollectionByName(db: DbOrTx, teamId: string, name: string) {
	const [row] = await db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.teamId, teamId),
				sql`lower(${collections.name}) = ${name.toLowerCase()}`,
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.limit(1);
	return row ?? null;
}

async function documentExists(
	db: DbOrTx,
	teamId: string,
	collectionId: string,
	parentDocumentId: string | null,
	title: string
): Promise<boolean> {
	const rows = await db
		.select({ id: documents.id })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				eq(documents.collectionId, collectionId),
				parentDocumentId
					? eq(documents.parentDocumentId, parentDocumentId)
					: isNull(documents.parentDocumentId),
				eq(documents.title, title),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	return rows.length > 0;
}

/**
 * Creates the collections and documents of the chosen templates and, for the
 * brain template, pins its inbox and journal collections for the MCP capture
 * tools unless the team already pinned something.
 *
 * The caller checks the `collection.create` capability. Everything runs in one
 * transaction, so a failure leaves no half-built structure behind.
 *
 * @throws {AccessDeniedError} when a collection of the same name exists but
 *         the user may not write to it.
 */
export async function applyWorkspaceTemplates(
	db: DbOrTx,
	input: ApplyWorkspaceTemplatesInput
): Promise<ApplyWorkspaceTemplatesResult> {
	return db.transaction((tx) => applyInTransaction(tx, input));
}

async function applyInTransaction(
	db: DbOrTx,
	input: ApplyWorkspaceTemplatesInput
): Promise<ApplyWorkspaceTemplatesResult> {
	const { teamId, userId } = input;
	const createdCollections: CollectionRow[] = [];
	const createdDocuments: DocumentRow[] = [];
	const roleTargets: { inbox?: string; journal?: string } = {};

	async function createTree(
		collectionId: string,
		parentDocumentId: string | null,
		spec: TemplateDocument
	): Promise<void> {
		// An existing page keeps its subtree as the user left it.
		if (await documentExists(db, teamId, collectionId, parentDocumentId, spec.title)) return;
		const doc = await createDocument(db, {
			title: spec.title,
			emoji: spec.emoji ?? null,
			content: markdownToTiptapJson(spec.markdown) as Record<string, unknown>,
			collectionId,
			parentDocumentId,
			teamId,
			createdById: userId,
		});
		createdDocuments.push(doc);
		for (const child of spec.children ?? []) {
			await createTree(collectionId, doc.id, child);
		}
	}

	for (const spec of planWorkspaceTemplates(input.templates, input.locale)) {
		let collection = await findActiveCollectionByName(db, teamId, spec.name);
		if (collection) {
			await assertCollectionWritableFor(db, userId, teamId, collection.id);
		} else {
			collection = await createCollection(db, {
				name: spec.name,
				description: spec.description,
				icon: spec.icon,
				teamId,
				createdById: userId,
			});
			createdCollections.push(collection);
		}
		if (spec.role) roleTargets[spec.role] = collection.id;
		for (const doc of spec.documents) {
			await createTree(collection.id, null, doc);
		}
	}

	if (roleTargets.inbox || roleTargets.journal) {
		const pinned = await getBrainCollections(db, teamId);
		await setBrainCollections(db, teamId, {
			inboxCollectionId: pinned.inboxCollectionId ?? roleTargets.inbox,
			journalCollectionId: pinned.journalCollectionId ?? roleTargets.journal,
		});
	}

	return {
		createdCollections,
		createdDocuments,
		openDocumentId: createdDocuments[0]?.id ?? null,
	};
}
