import { eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { COLLAB_LOAD_FAILED_REASON } from '#lib/shared/collab-reasons.ts';
import { DomainError, InfrastructureError } from '#lib/server/errors.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { redactDbError } from '#lib/server/collaboration/db-error.ts';
import { LOCK_TIMEOUT } from '#lib/server/collaboration/body-commit.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';
import { getLoggedCoverage } from '#lib/server/services/document-history.ts';
import { editorHistoryDelta } from '#lib/server/collaboration/history-capture.ts';

/**
 * The stored body of a document could not be turned into a Yjs state. Thrown
 * out of the load so that no connection ever sees an empty document in its
 * place. Hocuspocus forwards `reason` to the client with the rejection; callers
 * of the Body-Command Port get a domain error instead of an empty document.
 */
export class CollabLoadError extends DomainError {
	readonly reason = COLLAB_LOAD_FAILED_REASON;

	constructor(options?: { cause?: unknown }) {
		super('The document body cannot be opened for editing', options);
	}
}

/**
 * Turns a stored ProseMirror body into the Yjs state the editor opens. Throws
 * when the editor schema rejects the body (an unknown node type, content a node
 * does not allow). The one conversion, shared by the load and by the check that
 * tells an admin which documents would fail it.
 */
export async function contentToYState(content: unknown): Promise<Buffer> {
	const { prosemirrorJSONToYDoc } = await import('y-prosemirror');
	const Y = await import('yjs');
	const ydoc = prosemirrorJSONToYDoc(getEditorSchema(), content, 'prosemirror');
	try {
		return Buffer.from(Y.encodeStateAsUpdate(ydoc));
	} finally {
		ydoc.destroy();
	}
}

/**
 * Loads the initial Yjs state served to a joining collaboration client: the
 * cached `yjsDocuments` row if present, otherwise built once from the canonical
 * ProseMirror JSON in `documents.content` and then cached.
 *
 * Extracted from the `Database.fetch` closure so the read model is testable in
 * isolation (P0-3). The soft-delete guard lives here, up front, on purpose:
 * soft-deleting a document does NOT clear its cached `yjsDocuments` row, so a
 * filter on the rebuild fallback alone would still serve a trashed document
 * that was opened before. Checking `deletedAt` first covers BOTH paths.
 */
export async function loadCollabInitialState(
	db: DbOrTx,
	documentId: string
): Promise<Buffer | null> {
	const loaded = await loadOrCreateState(db, documentId);
	if (!loaded) return null;
	// In a transaction of its own, so a failure there cannot undo the state row.
	await recordBaseline(db, documentId, loaded.teamId, loaded.state);
	return loaded.served;
}

interface LoadedState {
	teamId: string;
	/** The stored Yjs state. */
	state: Buffer;
	/** What Hocuspocus is given: the state, or `null` for an empty body. */
	served: Buffer | null;
}

async function loadOrCreateState(db: DbOrTx, documentId: string): Promise<LoadedState | null> {
	// Under the document row lock, like every body writer (collaboration/CLAUDE.md):
	// the Yjs row is created here, also for an empty body, so the legacy writer of
	// the stdio MCP process, which takes the same lock and refuses documents with a
	// row, can never write a body the editor has just loaded as empty.
	return db.transaction(async (tx) => {
		// Like every body writer: wait for the row lock only so long (review 3, S).
		await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
		// A trashed document must never be loaded into the editor (P0-3). Checked
		// before the cache lookup because soft-delete leaves the cached state in place.
		const [doc] = await tx
			.select({
				content: documents.content,
				deletedAt: documents.deletedAt,
				teamId: documents.teamId,
			})
			.from(documents)
			.where(eq(documents.id, documentId))
			.for('no key update');
		if (!doc || doc.deletedAt !== null) return null;

		const [row] = await tx
			.select({ state: yjsDocuments.state })
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, documentId))
			.limit(1);
		if (row?.state) return { teamId: doc.teamId, state: row.state, served: row.state };

		const state = doc.content ? await convertOrFail(documentId, doc.content) : EMPTY_YJS_STATE;
		await storeInitialState(tx, documentId, state);
		logger.info('Created initial Yjs state from document content', {
			documentId,
			stateSize: state.length,
		});
		return { teamId: doc.teamId, state, served: doc.content ? state : null };
	});
}

/**
 * Brings the history log level with the stored body, credited to nobody
 * (origin `system`). Every writer logs its change as the difference to what
 * the log already holds, so whatever the log lacks would be recorded as the
 * next writer's own change. The log lacks something when:
 *
 *   - the document was created with content (REST, MCP, import, template) or
 *     predates the log: it has no entry at all, and the first person to change
 *     it would have the whole body recorded as theirs;
 *   - an earlier store kept the text but could not write its entry
 *     (`history-capture.ts`), or stored the state alone.
 *
 * Here, because every writer loads the document before it changes it. In its
 * own transaction and never fatal for the load: a document must open even when
 * its history cannot be written. Under the document row lock, like every body
 * writer, so a store of the same document that another process is still
 * flushing (a rolling deploy) is not read half-way. A log that holds more than
 * the stored state gets nothing appended (`editorHistoryDelta`).
 */
async function recordBaseline(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	state: Buffer
): Promise<void> {
	const Y = await import('yjs');
	const stored = new Y.Doc();
	try {
		try {
			Y.applyUpdate(stored, state);
		} catch {
			// Not a history problem: the stored body itself does not decode.
			// Hocuspocus is handed the same bytes and fails the load on them.
			logger.error('Stored Yjs state does not decode; history left as it is', { documentId });
			return;
		}
		const result = await db.transaction(async (tx) => {
			await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
			await tx
				.select({ id: documents.id })
				.from(documents)
				.where(eq(documents.id, documentId))
				.for('no key update');
			const logged = await getLoggedCoverage(tx, documentId, teamId);
			const delta = editorHistoryDelta(Y, stored, logged);
			if (!delta) return null;
			return appendDocumentUpdate(tx, {
				documentId,
				teamId,
				update: delta,
				authorUserId: null,
				origin: 'system',
			});
		});
		if (result && !result.ok) {
			logger.error('History log not brought level with the stored body', {
				documentId,
				reason: result.reason,
			});
		}
	} catch (err) {
		// Redacted: the insert's parameters are the Yjs state (review 3, finding D).
		const failure = redactDbError('Bringing the history log level', err);
		logger.error('Failed to bring the history log level with the stored body', {
			documentId,
			error: failure.message,
		});
		getErrorTracker().captureException(failure, {
			level: 'error',
			transaction: 'collab.loadInitialState',
			tags: { subsystem: 'collab' },
		});
	} finally {
		stored.destroy();
	}
}

/** Encoded state of an empty Y.Doc: what Hocuspocus loads for an empty body. */
const EMPTY_YJS_STATE = Buffer.from([0, 0]);

/**
 * H-1: returning null on a failure would make Hocuspocus load the document
 * empty, and the first keystroke would then replace the real body. Both
 * failures throw instead: Hocuspocus drops the document and rejects the
 * connection, and the editor stays read-only on the server-rendered content.
 */
async function convertOrFail(documentId: string, content: unknown): Promise<Buffer> {
	try {
		return await contentToYState(content);
	} catch (err) {
		// Only the error's name: a schema error quotes the offending nodes, with
		// their text (review 3, finding D). `findUnloadableDocuments` shows admins
		// which document fails.
		const failure = new Error(
			`Content conversion failed: ${err instanceof Error ? err.name : 'unknown error'}`
		);
		logger.error('Failed to convert document content to Yjs state', {
			documentId,
			error: failure.message,
		});
		getErrorTracker().captureException(failure, {
			level: 'fatal',
			transaction: 'collab.loadInitialState',
			tags: { subsystem: 'collab' },
		});
		throw new CollabLoadError({ cause: failure });
	}
}

async function storeInitialState(tx: DbOrTx, documentId: string, state: Buffer): Promise<void> {
	try {
		await tx.insert(yjsDocuments).values({ documentId, state, updatedAt: new Date() });
	} catch (err) {
		// Redacted: the insert's parameters are the Yjs state (review 3, finding D).
		const failure = redactDbError('Storing the initial Yjs state', err);
		logger.error('Failed to store the initial Yjs state', {
			documentId,
			error: failure.message,
		});
		getErrorTracker().captureException(failure, {
			level: 'fatal',
			transaction: 'collab.loadInitialState',
			tags: { subsystem: 'db' },
		});
		throw new InfrastructureError('db', { cause: failure });
	}
}
