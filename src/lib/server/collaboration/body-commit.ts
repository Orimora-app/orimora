/**
 * The single writer of a collaborative document body (design v3, §4.2,
 * `audit/2026-11-26-editor-yjs-design-v3.md`).
 *
 * `documents.content`/`text` is a projection of the Yjs state in
 * `yjs_documents`. Only {@link commitBody} writes it, always together with the
 * state it was derived from, in one transaction. Because nothing else writes the
 * projection, the column before a commit is exactly the body the side effects
 * last ran for: comparing against it tells whether this commit changed anything.
 *
 * Locking rules, for every caller:
 *   1. Take the document's `saveMutex` before calling, never inside a transaction.
 *   2. Inside, the `documents` row is locked `FOR NO KEY UPDATE` before
 *      `yjs_documents` is touched. Not `FOR UPDATE`: that conflicts with the
 *      foreign-key locks of backlink inserts, and two documents linking each
 *      other would deadlock when saved at the same time.
 */
import { bodyTextChanged } from '#lib/maintenance-state.ts';
import {
	changeVerifies,
	markChangedWithoutVerifying,
	markVerifiedByChange,
	responsibleUserIdOf,
} from '#lib/server/services/document-maintenance.ts';
import { and, eq, sql } from 'drizzle-orm';
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { bodiesEqual } from '#lib/server/services/body-equality.ts';
import { persistContent, recordContentUpdate } from '#lib/server/services/documents.ts';
import { extractMentionUserIds } from '#lib/server/services/mentions.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
import { persistYState, type ProjectedBody } from '#lib/server/collaboration/body-projection.ts';
import { dbErrorCode, redactDbError } from '#lib/server/collaboration/db-error.ts';

/** How long a commit waits for the row lock before it gives up and is retried. */
/** How long a body writer waits for a row lock before it fails (and is retried). */
export const LOCK_TIMEOUT = '5s';

/**
 * Postgres SQLSTATEs of failures that pass on their own: lock timeout,
 * deadlock, serialisation failure. They are rethrown, not answered by storing
 * the state alone: the store hook keeps the document in memory and retries.
 */
const TRANSIENT_CODES = new Set([
	'55P03', // lock_not_available (lock_timeout)
	'40P01', // deadlock_detected
	'40001', // serialization_failure
	'57P01', // admin_shutdown: the database is restarting
	'57P02', // crash_shutdown
	'57P03', // cannot_connect_now: the database is starting
	'53300', // too_many_connections
	// postgres.js connection errors (no SQLSTATE)
	'CONNECTION_CLOSED',
	'CONNECTION_ENDED',
	'CONNECTION_DESTROYED',
	'CONNECT_TIMEOUT',
	// Node network errors
	'ECONNREFUSED',
	'ECONNRESET',
	'ETIMEDOUT',
	'EPIPE',
]);

/**
 * Whether `err` is a failure that passes on its own: lock timeout, deadlock,
 * serialisation, and the database being unreachable or restarting (SQLSTATE
 * class 08, connection exception). A store that fails this way is retried.
 */
export function isTransientDbError(err: unknown): boolean {
	const code = dbErrorCode(err) ?? '';
	return TRANSIENT_CODES.has(code) || /^08[0-9A-Z]{3}$/.test(code);
}

/** A Yjs state and the projection derived from it, taken in one synchronous step. */
export interface BodySnapshot {
	state: Buffer;
	projected: ProjectedBody;
	/**
	 * Yjs snapshot (state vector and delete set) of `state`, announced to the
	 * editors once stored. The delete set matters: a change that only deletes
	 * moves no state vector (review 3, finding A).
	 */
	coverage: Buffer;
}

/** The two libraries a snapshot needs, loaded ahead so the snapshot itself is synchronous. */
export interface SnapshotModules {
	Y: Pick<typeof import('yjs'), 'encodeStateAsUpdate' | 'snapshot' | 'encodeSnapshot'>;
	ypm: { yDocToProsemirrorJSON: (doc: YDoc, field: string) => Record<string, unknown> };
}

export async function loadSnapshotModules(): Promise<SnapshotModules> {
	const [Y, ypm] = await Promise.all([import('yjs'), import('y-prosemirror')]);
	return { Y, ypm };
}

/**
 * Takes state and projection of `doc` in the same tick. Nothing may `await`
 * between the two, or an update arriving in between would make the projection
 * newer than the state it is stored with.
 */
export function snapshotYDoc(doc: YDoc, { Y, ypm }: SnapshotModules): BodySnapshot {
	const state = Buffer.from(Y.encodeStateAsUpdate(doc));
	const coverage = Buffer.from(Y.encodeSnapshot(Y.snapshot(doc)));
	const content = ypm.yDocToProsemirrorJSON(doc, 'prosemirror');
	return { state, coverage, projected: { content, text: tiptapJsonToPlainText(content) } };
}

export interface BodyCommitInput {
	documentId: string;
	teamId: string;
	snapshot: BodySnapshot;
	/** Credited as last editor; `null` when no user made the change. */
	authorUserId: string | null;
	/**
	 * Who made this change in a session (the editor's window authors). A content
	 * change of the responsible person among them verifies the document
	 * (`changeVerifies`). Left out by every API-driven writer.
	 */
	sessionAuthorUserIds?: readonly string[];
}

export type BodyCommitStatus =
	/** State written; projection and metadata too if the body changed. */
	| 'committed'
	/** Document missing, in another team or in the trash. Nothing written. */
	| 'gone'
	/** State over the size limit. Nothing written. */
	| 'too_large'
	/** The projection could not be written; the state was stored alone. */
	| 'state_only';

export interface BodyCommitResult {
	status: BodyCommitStatus;
	changed: boolean;
	/** The plain text differs beyond whitespace; `false` for a change of formatting alone. */
	textChanged: boolean;
	revision: number | null;
	/** Users mentioned now who were not mentioned before this commit. */
	newMentionUserIds: string[];
	/** When the document last changed before this commit; set only when `changed`. */
	previousUpdatedAt: Date | null;
}

const nothing = (status: BodyCommitStatus): BodyCommitResult => ({
	status,
	changed: false,
	textChanged: false,
	revision: null,
	newMentionUserIds: [],
	previousUpdatedAt: null,
});

/**
 * Writes the snapshot. State always (unless the document is gone or the state
 * too large); projection, revision, last editor and backlinks only when the body
 * changed. Side effects outside the database are the caller's job, driven by
 * the result.
 *
 * When the projection cannot be written the state is stored on its own and the
 * failure reported: the projection may lag the state, never lead it, and the
 * state (the actual document) is never lost because of a derived column.
 */
export async function commitBody(db: DbOrTx, input: BodyCommitInput): Promise<BodyCommitResult> {
	try {
		return await db.transaction((tx) => commitInTransaction(tx, input));
	} catch (err) {
		// Redacted first: the failed query carries the body (review 3, finding D).
		const failure = redactDbError('Body commit', err);
		if (isTransientDbError(failure)) throw failure;
		return storeStateAlone(db, input, failure);
	}
}

async function commitInTransaction(tx: DbOrTx, input: BodyCommitInput): Promise<BodyCommitResult> {
	const { documentId, teamId, snapshot, authorUserId } = input;
	await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));

	const [current] = await tx
		.select({
			content: documents.content,
			text: documents.text,
			createdById: documents.createdById,
			deletedAt: documents.deletedAt,
			updatedAt: documents.updatedAt,
		})
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
		.for('no key update');
	if (!current || current.deletedAt) return nothing('gone');

	const sizeCheck = await persistYState(tx, documentId, snapshot.state);
	if (!sizeCheck.ok) return nothing('too_large');

	const { content, text } = snapshot.projected;
	if (bodiesEqual(current.content, content)) return nothing('committed');

	await persistContent(tx, documentId, content, text);
	const updated = await recordContentUpdate(
		tx,
		{ userId: authorUserId, teamId },
		documentId,
		content
	);

	const textChanged = bodyTextChanged(current.text, text);
	const verifies = changeVerifies({
		textChanged,
		responsibleUserId: responsibleUserIdOf(current),
		sessionAuthorUserIds: input.sessionAuthorUserIds ?? [],
	});
	if (verifies) await markVerifiedByChange(tx, documentId, teamId, new Date());
	else if (textChanged) await markChangedWithoutVerifying(tx, documentId, teamId, new Date());

	const before = extractMentionUserIds(current.content);
	const newMentionUserIds = [...extractMentionUserIds(content)].filter((id) => !before.has(id));
	return {
		status: 'committed',
		changed: true,
		textChanged,
		revision: updated?.revision ?? null,
		newMentionUserIds,
		previousUpdatedAt: current.updatedAt,
	};
}

async function storeStateAlone(
	db: DbOrTx,
	input: BodyCommitInput,
	cause: Error
): Promise<BodyCommitResult> {
	const { documentId, teamId, snapshot } = input;
	// Reported before the fallback: if that fails too, its error propagates and
	// this one would otherwise never be seen (review 2, finding 6). `cause` is
	// redacted already; the logger gets only its code.
	logger.error('Body projection could not be written; storing the Yjs state alone', {
		documentId,
		errorCode: dbErrorCode(cause),
	});
	getErrorTracker().captureException(cause, {
		level: 'fatal',
		transaction: 'collab.commitBody',
		tags: { subsystem: 'collab' },
	});
	try {
		return await db.transaction(async (tx) => {
			await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
			const [current] = await tx
				.select({ deletedAt: documents.deletedAt })
				.from(documents)
				.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
				.for('no key update');
			if (!current || current.deletedAt) return nothing('gone');
			const sizeCheck = await persistYState(tx, documentId, snapshot.state);
			return sizeCheck.ok ? nothing('state_only') : nothing('too_large');
		});
	} catch (err) {
		throw redactDbError('Storing the body state alone', err);
	}
}
