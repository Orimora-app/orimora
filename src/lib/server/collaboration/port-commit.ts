/**
 * How a body command commits (design v3, §4.4; `document-body-service.ts` is
 * the command API around it). Under the document's save mutex:
 *
 *   1. `settleEditorChanges`: editor changes waiting to be stored are committed
 *      first, through the store path, credited to their authors.
 *   2. `applyAndCommit`: the command's change, its snapshot and its history
 *      delta in one tick, then one commit through the single writer. A failed
 *      commit undoes exactly this change.
 */
import type { Doc as YDoc } from 'yjs';
import type * as YProsemirror from 'y-prosemirror';
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { DocumentUpdateActor, DocumentUpdateOrigin } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { InfrastructureError, ValidationError } from '#lib/server/errors.ts';
import { logger } from '#lib/server/logger.ts';
import type { ServiceActor } from '#lib/server/services/access-control.ts';
import { getLoggedStateVector } from '#lib/server/services/document-history.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';
import type { ProjectedBody } from '#lib/server/collaboration/body-projection.ts';
import {
	commitBody,
	snapshotYDoc,
	type BodyCommitResult,
	type BodySnapshot,
} from '#lib/server/collaboration/body-commit.ts';
import { hasUnsettledEditorWork } from '#lib/server/collaboration/collab-authors.ts';
import { announceStored, storeCollabDocument } from '#lib/server/collaboration/collab-store.ts';
import { redactDbError } from '#lib/server/collaboration/db-error.ts';

/** Rounds `settleEditorChanges` waits for the editors to pause before it gives up. */
const MAX_SETTLE_ROUNDS = 5;

/**
 * Commits editor changes that arrived before this command through the store
 * path, credited to their authors, then reads the history log's state vector.
 * Repeats while editors keep sending during those awaits, or while a history
 * entry for a stored edit is still owed, so that it returns with nothing of
 * theirs uncommitted or unlogged. The caller applies the mutation and takes
 * the snapshot right after, without an await, so no editor change lands in the
 * port's commit under the API actor (review 3, finding C).
 *
 * Hocuspocus records an update's author (`onChange`) in the microtask after it
 * applies the update, so the check after each await sees every update applied
 * before it.
 */
export async function settleEditorChanges(
	db: DbOrTx,
	teamId: string,
	documentId: string,
	live: YDoc
): Promise<Uint8Array | null> {
	for (let round = 0; round < MAX_SETTLE_ROUNDS; round++) {
		let tooLarge = false;
		if (hasUnsettledEditorWork(documentId)) {
			const stored = await storeCollabDocument(db, {
				documentName: documentId,
				document: live,
				callerRetries: true,
			});
			tooLarge = stored?.status === 'too_large';
		}
		const loggedSV = await getLoggedStateVector(db, documentId, teamId);
		// Over the size limit nothing of the editors' can be stored, however often
		// this repeats. The port's own commit meets the same limit and answers
		// with its size error, which says more than "try again".
		if (tooLarge || !hasUnsettledEditorWork(documentId)) return loggedSV;
	}
	// Editors never paused, or their changes could not be stored: the port
	// does not write over them. The caller may retry.
	throw new InfrastructureError('db', {
		message: 'Document has editor changes that could not be committed first',
	});
}

/**
 * Applies the mutation to the live document and commits it. If the commit
 * fails, exactly this mutation is undone: left in the document, the next store
 * would commit it as an editor change, credited to whoever edited last, while
 * the caller was told the write failed (review finding 2). The undo tracks only
 * this command's transaction, so editor changes that arrived meanwhile stay.
 */
export async function applyAndCommit(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	live: YDoc,
	/** Applies the command's change to the document (inside a transaction). */
	apply: (doc: YDoc) => void,
	ctx: {
		Y: typeof import('yjs');
		ypm: typeof YProsemirror;
		origin: DocumentUpdateOrigin;
		/** The credential behind the command, for the history log. */
		credential?: DocumentUpdateActor;
		/** The history log's state vector, read under the mutex (`settleEditorChanges`). */
		loggedSV: Uint8Array | null;
	}
): Promise<{ projected: ProjectedBody; result: BodyCommitResult; snapshot: BodySnapshot } | null> {
	// A Hocuspocus "local" origin: broadcast to editors and stored like any
	// change, attributed to nobody (no user context).
	const portOrigin = { source: 'local', context: {} };
	const undo = new ctx.Y.UndoManager(live.getXmlFragment('prosemirror'), {
		trackedOrigins: new Set([portOrigin]),
		captureTimeout: 0,
	});
	try {
		live.transact(() => apply(live), portOrigin);
		// Same tick as the mutation: nothing an editor sends can land in between.
		const snapshot = snapshotYDoc(live, ctx);
		const historyDelta = Buffer.from(
			ctx.loggedSV
				? ctx.Y.encodeStateAsUpdate(live, ctx.loggedSV)
				: ctx.Y.encodeStateAsUpdate(live)
		);
		const committed = await commitPortWrite(db, actor, documentId, {
			snapshot,
			historyDelta,
			origin: ctx.origin,
			credential: ctx.credential,
		});
		if (!committed) {
			// Trashed between the early check and the row lock: nothing was stored,
			// so the mutation must not stay in the live document either (review 2, #4).
			undo.undo();
			return null;
		}
		announceStored(live, committed.snapshot);
		return committed;
	} catch (err) {
		undo.undo();
		throw err;
	} finally {
		undo.destroy();
	}
}

/**
 * Commits the port's change through the single writer and records it in the
 * history log, in one transaction. Caller holds the document's save mutex and
 * took `snapshot` and `historyDelta` in the same tick as the mutation, against
 * the log as read under the mutex: read earlier, a store in between could have
 * logged part of it already and the delta would count it twice.
 */
/** What one body command stores: the body, and its entry in the history log. */
interface PortWrite {
	snapshot: BodySnapshot;
	historyDelta: Buffer;
	origin: DocumentUpdateOrigin;
	credential?: DocumentUpdateActor;
}

async function commitPortWrite(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	write: PortWrite
): Promise<{ projected: ProjectedBody; result: BodyCommitResult; snapshot: BodySnapshot } | null> {
	try {
		return await commitPortTransaction(db, actor, documentId, write);
	} catch (err) {
		// The history insert's parameters are the Yjs update (review 3, finding D).
		throw redactDbError('Body command commit', err);
	}
}

function commitPortTransaction(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	write: PortWrite
): Promise<{ projected: ProjectedBody; result: BodyCommitResult; snapshot: BodySnapshot } | null> {
	const { snapshot } = write;
	return db.transaction(async (tx) => {
		const result = await commitBody(tx, {
			documentId,
			teamId: actor.teamId,
			snapshot,
			authorUserId: actor.userId,
		});
		if (result.status === 'gone') return null;
		if (result.status === 'too_large') {
			throw new ValidationError(
				`Document body exceeds the ${config.collabMaxYjsStateBytes}-byte collaborative state limit`
			);
		}
		// The projection could not be written. The port fails as a whole: the
		// caller gets an error instead of a body that export and search never see.
		// A server failure (503), not invalid input (review 3, finding J).
		if (result.status === 'state_only') {
			throw new InfrastructureError('db', { message: 'Document body could not be stored' });
		}
		if (result.changed) await recordPortHistory(tx, actor, documentId, write);
		return { projected: snapshot.projected, result, snapshot };
	});
}

/** Appends the port's delta to the history log (Option C), exact author and origin. */
async function recordPortHistory(
	tx: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	write: PortWrite
): Promise<void> {
	const { origin } = write;
	const appendRes = await appendDocumentUpdate(tx, {
		documentId,
		teamId: actor.teamId,
		update: write.historyDelta,
		authorUserId: actor.userId,
		origin,
		actor: write.credential,
	});
	if (appendRes.ok) return;
	if (appendRes.reason === 'invalid') {
		// An undecodable delta is an internal bug — fail the whole write (rolls
		// back state, content and metadata) rather than persist a change we
		// cannot record in history.
		throw new ValidationError('Body command produced an invalid history update');
	}
	// too_large (M-4): the write is valid but exceeds the history size limit.
	// Keep the write; surface the dropped-history gap for alerting.
	logger.error(
		'External body write exceeds the history size limit — persisted but NOT recorded in history',
		{ documentId, origin, limitBytes: appendRes.limit }
	);
}
