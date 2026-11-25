/**
 * Starter structures for a workspace: "AI second brain", "PARA filing" and
 * "team handbook". Applying one creates its collections and documents; several
 * can be applied together, and the content adapts to the combination (the
 * brain README then describes the PARA collections instead of duplicating a
 * projects hub).
 *
 * Applying again adds only what is missing, matched by name: an open collection
 * with the same name is reused, and a page whose title already exists at the
 * same place is left alone together with everything below it. Renamed or
 * trashed pieces count as missing and are created again.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { collections, documents } from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { markdownToTiptapJson } from '#lib/utils/markdown.ts';
import { de } from '#lib/server/workspace-templates/de.ts';
import { en } from '#lib/server/workspace-templates/en.ts';
import {
	WORKSPACE_TEMPLATE_IDS,
	WORKSPACE_TEMPLATE_LOCALES,
	type TemplateCollection,
	type TemplateDocument,
	type WorkspaceTemplateContent,
	type WorkspaceTemplateId,
	type WorkspaceTemplateLocale,
} from '#lib/server/workspace-templates/types.ts';
import type { Capability } from '#lib/server/policies/index.ts';
import { AccessDeniedError, type ServiceActor } from './access-control';
import { assertCollectionWritableFor } from './collection-write-guard';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { getBrainCollections, isActiveCollectionInTeam, setBrainCollections } from './teams';

const CONTENT: Record<WorkspaceTemplateLocale, WorkspaceTemplateContent> = { en, de };

export interface ApplyWorkspaceTemplatesInput {
	templates: readonly WorkspaceTemplateId[];
	/** Language of the created content; anything unknown falls back to English. */
	locale: string;
}

/**
 * What applying a structure needs. The collections are visible to the whole
 * team, so this is an admin action (`settings.team_edit`) on top of the two
 * create capabilities.
 */
export const WORKSPACE_TEMPLATE_CAPABILITIES = [
	'settings.team_edit',
	'collection.create',
	'document.create',
] as const satisfies readonly Capability[];

/** Changing the team-wide capture targets is its own right, as in the settings. */
const PIN_CAPABILITY: Capability = 'developer.mcp';

export function canApplyWorkspaceTemplates(actor: {
	isSystemAdmin?: boolean | null;
	capabilities: ReadonlySet<Capability>;
}): boolean {
	return (
		actor.isSystemAdmin === true ||
		WORKSPACE_TEMPLATE_CAPABILITIES.every((c) => actor.capabilities.has(c))
	);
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

/**
 * An open collection of that name to build into, oldest first. Restricted
 * collections are never reused: starter pages placed there would be invisible
 * to the team, and a team-wide capture target must be writable by everyone.
 */
async function findReusableCollectionByName(db: DbOrTx, teamId: string, name: string) {
	const [row] = await db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.teamId, teamId),
				sql`lower(${collections.name}) = ${name.toLowerCase()}`,
				eq(collections.isRestricted, false),
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.orderBy(asc(collections.createdAt), asc(collections.id))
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
 * Creates the collections and documents of the chosen templates. For the brain
 * template it also points the MCP capture tools at the new inbox and journal,
 * but only for an actor who may change those targets (`developer.mcp`) and
 * only where no working target is set.
 *
 * Runs in one transaction under a per-team lock: a failure leaves nothing
 * half-built, and two submits at once cannot create the structure twice.
 *
 * @throws {AccessDeniedError} `NO_CAPABILITY` when the actor may not apply
 *         structures; `NO_PERMISSION` when a same-named open collection exists
 *         that the actor may not write to.
 */
export async function applyWorkspaceTemplates(
	db: DbOrTx,
	actor: ServiceActor,
	input: ApplyWorkspaceTemplatesInput
): Promise<ApplyWorkspaceTemplatesResult> {
	if (!canApplyWorkspaceTemplates(actor)) {
		const missing =
			WORKSPACE_TEMPLATE_CAPABILITIES.find((c) => !actor.capabilities.has(c)) ??
			WORKSPACE_TEMPLATE_CAPABILITIES[0];
		throw new AccessDeniedError(
			'NO_CAPABILITY',
			{ kind: 'collection', id: 'workspace-template' },
			{ capability: missing }
		);
	}
	return db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${'workspace-templates:' + actor.teamId}))`
		);
		return applyInTransaction(tx, actor, input);
	});
}

async function applyInTransaction(
	db: DbOrTx,
	actor: ServiceActor,
	input: ApplyWorkspaceTemplatesInput
): Promise<ApplyWorkspaceTemplatesResult> {
	const { teamId, userId } = actor;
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
		let collection = await findReusableCollectionByName(db, teamId, spec.name);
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

	const mayPin = actor.isSystemAdmin || actor.capabilities.has(PIN_CAPABILITY);
	if (mayPin && (roleTargets.inbox || roleTargets.journal)) {
		const pinned = await getBrainCollections(db, teamId);
		// A target whose collection was trashed or archived counts as unset.
		const working = async (id: string | null) =>
			id !== null && (await isActiveCollectionInTeam(db, id, teamId)) ? id : null;
		await setBrainCollections(db, teamId, {
			inboxCollectionId: (await working(pinned.inboxCollectionId)) ?? roleTargets.inbox,
			journalCollectionId: (await working(pinned.journalCollectionId)) ?? roleTargets.journal,
		});
	}

	return {
		createdCollections,
		createdDocuments,
		openDocumentId: createdDocuments[0]?.id ?? null,
	};
}
