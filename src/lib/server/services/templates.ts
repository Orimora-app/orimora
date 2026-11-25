import { eq, and, asc, isNull } from 'drizzle-orm';
import { documentTemplates, collections, documents } from '#lib/server/db/schema/index.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
import { canReadDocument, type ReadAccessContext } from './access-control';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
export const EMPTY_TIPTAP_DOCUMENT: Record<string, unknown> = { type: 'doc', content: [] };

export const TEMPLATE_NOT_FOUND = 'TEMPLATE_NOT_FOUND';

export interface CreateTemplateInput {
	teamId: string;
	createdById: string;
	name: string;
	title?: string;
	emoji?: string | null;
	content?: Record<string, unknown>;
	defaultCollectionId?: string | null;
}

export interface UpdateTemplateInput {
	name?: string;
	title?: string;
	emoji?: string | null;
	content?: Record<string, unknown>;
	defaultCollectionId?: string | null;
}

/**
 * Returns a template if it exists and belongs to the team.
 */
export async function getTemplateForTeam(db: Db, id: string, teamId: string) {
	const [row] = await db
		.select()
		.from(documentTemplates)
		.where(and(eq(documentTemplates.id, id), eq(documentTemplates.teamId, teamId)))
		.limit(1);
	return row ?? null;
}

/**
 * Lightweight rows for palette / settings lists.
 */
export async function listTemplatesForTeam(db: Db, teamId: string) {
	return db
		.select({
			id: documentTemplates.id,
			name: documentTemplates.name,
			title: documentTemplates.title,
			emoji: documentTemplates.emoji,
		})
		.from(documentTemplates)
		.where(eq(documentTemplates.teamId, teamId))
		.orderBy(asc(documentTemplates.name));
}

async function resolveDefaultCollectionId(
	db: Db,
	teamId: string,
	defaultCollectionId: string | null | undefined
): Promise<string | null> {
	if (defaultCollectionId == null) return null;
	const [col] = await db
		.select({ id: collections.id })
		.from(collections)
		.where(
			and(
				eq(collections.id, defaultCollectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);
	return col?.id ?? null;
}

/**
 * Creates a team-scoped document template.
 */
export async function createDocumentTemplate(db: Db, input: CreateTemplateInput) {
	const content = input.content ?? EMPTY_TIPTAP_DOCUMENT;
	const text = tiptapJsonToPlainText(content as object);
	const defaultCollectionId = await resolveDefaultCollectionId(
		db,
		input.teamId,
		input.defaultCollectionId
	);

	const row = firstRowOrThrow(
		await db
			.insert(documentTemplates)
			.values({
				teamId: input.teamId,
				createdById: input.createdById,
				name: input.name,
				title: input.title ?? 'Untitled',
				emoji: input.emoji ?? null,
				content,
				text,
				defaultCollectionId,
			})
			.returning(),
		'createTemplate'
	);

	return row ?? null;
}

/**
 * Use-case: turn an existing document into a team template. Owns the source read
 * (team-scoped, excludes trashed docs — P0-5), the A3-H-11 read-access gate
 * (capability alone is IDOR), and the template creation — so the route stays a
 * thin transport layer with no direct DB access. Returns the created template,
 * or `null` when the source is missing, trashed, or not readable by the actor
 * (the route maps all three to 404 — no existence enumeration).
 */
export async function convertDocumentToTemplate(
	db: Db,
	actor: ReadAccessContext,
	documentId: string
) {
	const [doc] = await db
		.select()
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!doc) return null;

	if (!(await canReadDocument(db, actor, doc))) return null;

	const content =
		doc.content && typeof doc.content === 'object' && !Array.isArray(doc.content)
			? (doc.content as Record<string, unknown>)
			: {};

	return createDocumentTemplate(db, {
		teamId: actor.teamId,
		createdById: actor.userId,
		name: doc.title ?? 'Untitled Template',
		title: doc.title ?? undefined,
		content,
		defaultCollectionId: doc.collectionId,
	});
}

/**
 * Updates fields on a team template. Unknown `defaultCollectionId` is stored as null.
 */
export async function updateDocumentTemplate(
	db: Db,
	teamId: string,
	id: string,
	input: UpdateTemplateInput
) {
	const existing = await getTemplateForTeam(db, id, teamId);
	if (!existing) return null;

	const name = input.name ?? existing.name;
	const title = input.title ?? existing.title;
	const emoji = input.emoji !== undefined ? input.emoji : existing.emoji;
	const content =
		input.content !== undefined ? input.content : (existing.content as Record<string, unknown>);
	const text =
		input.content !== undefined ? tiptapJsonToPlainText(content as object) : existing.text;

	let defaultCollectionId = existing.defaultCollectionId;
	if (input.defaultCollectionId !== undefined) {
		defaultCollectionId = await resolveDefaultCollectionId(
			db,
			teamId,
			input.defaultCollectionId
		);
	}

	const [row] = await db
		.update(documentTemplates)
		.set({
			name,
			title,
			emoji,
			content,
			text,
			defaultCollectionId,
			updatedAt: new Date(),
		})
		.where(and(eq(documentTemplates.id, id), eq(documentTemplates.teamId, teamId)))
		.returning();

	return row ?? null;
}

/**
 * Deletes a template if it belongs to the team.
 */
export async function deleteDocumentTemplate(db: Db, id: string, teamId: string) {
	const [row] = await db
		.delete(documentTemplates)
		.where(and(eq(documentTemplates.id, id), eq(documentTemplates.teamId, teamId)))
		.returning({ id: documentTemplates.id });
	return row ?? null;
}

function nextDuplicateTemplateName(existingNames: Set<string>, baseName: string): string {
	let candidate = `${baseName} (copy)`;
	let n = 2;
	while (existingNames.has(candidate)) {
		candidate = `${baseName} (copy ${n})`;
		n += 1;
	}
	return candidate;
}

/**
 * Clones a template in the same team with a unique display name.
 */
export async function duplicateDocumentTemplate(
	db: Db,
	teamId: string,
	sourceId: string,
	createdById: string
) {
	const src = await getTemplateForTeam(db, sourceId, teamId);
	if (!src) return null;

	const names = await db
		.select({ name: documentTemplates.name })
		.from(documentTemplates)
		.where(eq(documentTemplates.teamId, teamId));
	const nameSet = new Set(names.map((r) => r.name));
	const name = nextDuplicateTemplateName(nameSet, src.name);

	return createDocumentTemplate(db, {
		teamId,
		createdById,
		name,
		title: src.title,
		emoji: src.emoji,
		content: src.content as Record<string, unknown>,
		defaultCollectionId: src.defaultCollectionId,
	});
}
