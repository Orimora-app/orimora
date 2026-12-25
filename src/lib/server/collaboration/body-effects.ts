/**
 * Side effects of a committed body change (design v3, §4.3). Runs after
 * {@link commitBody}, outside its transaction, and only when the body changed.
 *
 * Editor changes (the store hook) get everything that used to hang on the HTTP
 * save: points for every author, the debounced webhook, the reader fan-out and
 * mention pings. Port changes (MCP, REST v1) get mention pings only: their
 * surfaces already fire the webhook and the reader fan-out themselves, and
 * points are for editing in the app (decision E3).
 *
 * Each effect is isolated: a failure is logged and does not stop the others.
 * Nothing here is transactional; a crash after the commit loses the
 * notifications of that one change, as before.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents, users } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { listDocumentReaderIds } from '#lib/server/services/access-control.ts';
import { emitDocumentContentUpdated } from '#lib/server/services/document-events.ts';
import { dispatchDocumentUpdatedNotifications, notify } from '#lib/server/services/notify.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { resolveDocumentUpdateAction } from '#lib/server/gamification/actions.ts';
import { buildGamificationMeta, type AwardMeta } from '#lib/server/gamification/award-meta.ts';
import type { BodyCommitResult } from '#lib/server/collaboration/body-commit.ts';

export interface BodyChange {
	documentId: string;
	teamId: string;
	result: BodyCommitResult;
	/** Everyone who edited in this window, oldest first; the last is the main author. */
	authorUserIds: readonly string[];
	origin: 'editor' | 'port';
}

interface ChangedDocument {
	id: string;
	title: string;
	collectionId: string | null;
	createdById: string | null;
}

/**
 * Runs the side effects of `change`. Returns what each author earned, for the
 * caller to show (the store hook has no HTTP response to carry it).
 */
export async function publishBodyChanged(
	db: DbOrTx,
	change: BodyChange
): Promise<Map<string, AwardMeta>> {
	const awards = new Map<string, AwardMeta>();
	if (!change.result.changed) return awards;

	const [doc] = await db
		.select({
			id: documents.id,
			title: documents.title,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, change.documentId),
				eq(documents.teamId, change.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!doc) return awards;

	const authors = [...new Set(change.authorUserIds)];
	const mainAuthor = authors.at(-1) ?? null;
	const actorLabel = mainAuthor ? await labelOf(db, mainAuthor) : '';

	if (change.origin === 'editor') {
		await awardAuthors(db, change, doc, authors, awards);
		if (mainAuthor) {
			emitDocumentContentUpdated(db, change.teamId, mainAuthor, doc.id);
			dispatchDocumentUpdatedNotifications(db, {
				teamId: change.teamId,
				actorId: mainAuthor,
				actorLabel,
				documentId: doc.id,
				documentTitle: doc.title,
				excludeUserIds: authors,
			});
		}
	}

	await pingNewMentions(db, change, doc, authors, mainAuthor, actorLabel);
	return awards;
}

async function awardAuthors(
	db: DbOrTx,
	change: BodyChange,
	doc: ChangedDocument,
	authors: readonly string[],
	awards: Map<string, AwardMeta>
): Promise<void> {
	const lastUpdatedAt = change.result.previousUpdatedAt ?? new Date();
	for (const author of authors) {
		try {
			const action = resolveDocumentUpdateAction({
				actorId: author,
				ownerId: doc.createdById,
				lastUpdatedAt,
				textChanged: change.result.textChanged,
			});
			const award = await awardPoints(db, author, change.teamId, action, doc.id, 'document');
			const meta = buildGamificationMeta(award);
			if (meta) awards.set(author, meta);
		} catch (err) {
			logger.error('Awarding points for a body change failed', {
				documentId: doc.id,
				userId: author,
				error: err,
			});
		}
	}
}

/**
 * Pings each newly mentioned teammate who may read the document. Authors of the
 * change are left out: mentioning yourself is not news.
 */
async function pingNewMentions(
	db: DbOrTx,
	change: BodyChange,
	doc: ChangedDocument,
	authors: readonly string[],
	mainAuthor: string | null,
	actorLabel: string
): Promise<void> {
	const candidates = change.result.newMentionUserIds.filter((id) => !authors.includes(id));
	if (candidates.length === 0) return;
	try {
		const teammates = await db
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.teamId, change.teamId), inArray(users.id, candidates)));
		// A3-M-19: never leak a restricted document's title to someone who cannot read it.
		const readers = new Set(await listDocumentReaderIds(db, change.teamId, doc));
		for (const { id } of teammates) {
			if (!readers.has(id)) continue;
			void notify(db, {
				userId: id,
				teamId: change.teamId,
				template: { type: 'mention', actorLabel, documentTitle: doc.title },
				entityId: doc.id,
				entityType: 'document',
				...(mainAuthor ? { actorId: mainAuthor } : {}),
				url: `/doc/${doc.id}`,
			});
		}
	} catch (err) {
		logger.error('Mention pings for a body change failed', { documentId: doc.id, error: err });
	}
}

/** Display label of a user: name, else e-mail (as the HTTP route used). */
async function labelOf(db: DbOrTx, userId: string): Promise<string> {
	const [row] = await db
		.select({ name: users.name, email: users.email })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row?.name?.trim() || row?.email || '';
}
