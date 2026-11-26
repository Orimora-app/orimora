/**
 * Body-Command Port (see `audit/2026-06-27-mcp-collab-write-yjs-design.md`, §6
 * Stufe 1, E1/E5). The single in-process way for non-editor writers (MCP, REST
 * v1) to change a document body: every change is applied to the authoritative
 * Yjs CRDT via the running Hocuspocus instance, then the projection + metadata
 * are flushed synchronously so readers see the change immediately (C6).
 *
 * Two layers:
 *   - Pure content transforms (replace/append/prepend/insertAfterHeading) that
 *     operate on ProseMirror JSON only — the new chunk is the only thing parsed
 *     from Markdown, the existing body is never round-tripped through Markdown.
 *   - `applyBodyCommand`, the thin orchestration that opens a direct connection,
 *     mutates the Y.Doc, and dual-flushes (yjs state + content/revision).
 *
 * Authorization is enforced here (E5, defense-in-depth): the direct connection
 * bypasses the socket `onAuthenticate`, so the Port re-asserts write access.
 */
import type { Doc as YDoc } from 'yjs';
import type * as YProsemirror from 'y-prosemirror';
import type { Server } from '@hocuspocus/server';
import { and, eq } from 'drizzle-orm';
import type { Schema } from 'prosemirror-model';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { markdownToTiptapJson } from '#lib/utils/markdown.ts';
import { assertResourceAccess, type ServiceActor } from '#lib/server/services/access-control.ts';
import {
	appendDocumentUpdate,
	getLoggedStateVector,
	maybeCreateSnapshot,
} from '#lib/server/services/document-history.ts';
import { logger } from '#lib/server/logger.ts';
import type { DocumentUpdateOrigin } from '#lib/server/db/schema/index.ts';
import { InfrastructureError, ValidationError } from '#lib/server/errors.ts';
import { patchContent } from './document-body-patch';
import { getCollaborationServer } from './hocuspocus';
import { deriveContentFromJSON, type ProjectedBody } from './body-projection';
import { commitBody, snapshotYDoc, type BodyCommitResult, type BodySnapshot } from './body-commit';
import { publishBodyChanged } from './body-effects';
import { redactDbError } from './db-error';
import { announceStored, storeCollabDocument } from './collab-store';
import { hasPendingAuthors } from './collab-authors';
import { config } from '#lib/server/config.ts';

/** ProseMirror document JSON (`{ type: 'doc', content: [...] }`). */
export type DocJson = Record<string, unknown>;

/** A pure transform from the current body JSON to the next body JSON. */
export type BodyMutation = (current: DocJson) => DocJson;

/**
 * Per-call options. `server` injects the collaboration authority — defaults to
 * the process singleton in production; tests pass a throwaway server bound to
 * the test transaction so the real `openDirectConnection` path runs under
 * rollback isolation (no global-singleton/committed-DB coupling).
 */
export interface BodyCommandOptions {
	server?: Server;
	/**
	 * Where this write came from — recorded in the collaborative-history log
	 * (Option C). External writers pass their surface; defaults to `'rest'`.
	 */
	origin?: DocumentUpdateOrigin;
}

/** Thrown by {@link insertAfterHeadingContent} when no heading matches. */
export class HeadingNotFoundError extends Error {
	constructor(public readonly heading: string) {
		super(`No heading found matching "${heading}"`);
		this.name = 'HeadingNotFoundError';
	}
}

function docNodes(json: DocJson): unknown[] {
	const content = (json as { content?: unknown }).content;
	return Array.isArray(content) ? content : [];
}

function makeDoc(nodes: unknown[]): DocJson {
	return { type: 'doc', content: nodes };
}

function isHeadingNode(node: unknown): boolean {
	return (
		typeof node === 'object' && node !== null && (node as { type?: unknown }).type === 'heading'
	);
}

/** Concatenated plain text of a ProseMirror node and its descendants. */
function nodeText(node: unknown): string {
	if (typeof node !== 'object' || node === null) return '';
	const n = node as { text?: unknown; content?: unknown };
	if (typeof n.text === 'string') return n.text;
	if (Array.isArray(n.content)) return n.content.map(nodeText).join('');
	return '';
}

/** Replaces the whole body with `next`. */
export function replaceContent(_current: DocJson, next: DocJson): DocJson {
	return next;
}

/** Appends the chunk's top-level nodes after the existing body. */
export function appendContent(current: DocJson, chunk: DocJson): DocJson {
	return makeDoc([...docNodes(current), ...docNodes(chunk)]);
}

/** Prepends the chunk's top-level nodes before the existing body. */
export function prependContent(current: DocJson, chunk: DocJson): DocJson {
	return makeDoc([...docNodes(chunk), ...docNodes(current)]);
}

/**
 * Inserts the chunk's nodes immediately after the first heading whose text
 * matches `heading` (case-insensitive, whitespace-trimmed, any level). Throws
 * {@link HeadingNotFoundError} when no heading matches.
 */
export function insertAfterHeadingContent(
	current: DocJson,
	heading: string,
	chunk: DocJson
): DocJson {
	const nodes = docNodes(current);
	const target = heading.trim().toLowerCase();
	const idx = nodes.findIndex(
		(n) => isHeadingNode(n) && nodeText(n).trim().toLowerCase() === target
	);
	if (idx === -1) throw new HeadingNotFoundError(heading);
	return makeDoc([...nodes.slice(0, idx + 1), ...docNodes(chunk), ...nodes.slice(idx + 1)]);
}

/**
 * Applies `mutate` to a live Y.Doc in place and returns the resulting projection.
 * Synchronous so it can run inside a Hocuspocus `transact` (and a plain
 * `ydoc.transact` in tests). `ypm`/`schema` are injected so the dynamic
 * y-prosemirror import happens once, outside the sync callback.
 */
export function applyContentToYDoc(
	doc: YDoc,
	ypm: typeof YProsemirror,
	schema: Schema,
	mutate: BodyMutation
): ProjectedBody {
	const fragment = doc.getXmlFragment('prosemirror');
	const current = ypm.yDocToProsemirrorJSON(doc, 'prosemirror') as DocJson;
	const next = mutate(current);
	// nodeFromJSON validates the shape against the editor schema — before any Yjs
	// mutation, so a bad command is a no-op. It throws a plain ProseMirror error on
	// schema-invalid (but well-formed) JSON; wrap it as a ValidationError so the
	// boundary maps it to 422 instead of an unclassified 500.
	let pmNode;
	try {
		pmNode = schema.nodeFromJSON(next);
		// nodeFromJSON builds the node but does NOT verify content expressions
		// (it uses `create`, not `createChecked`) — an empty doc or a block in the
		// wrong place would pass and reach the CRDT. `check()` closes that gap so
		// a bad command stays a no-op (critic MITTEL-3).
		pmNode.check();
	} catch (err) {
		throw new ValidationError('Document content is not valid for the editor schema', {
			cause: err,
		});
	}
	ypm.updateYFragment(doc, fragment, pmNode, { mapping: new Map(), isOMark: new Map() });
	return deriveContentFromJSON(ypm.yDocToProsemirrorJSON(doc, 'prosemirror') as DocJson);
}

/**
 * Applies a body mutation to the authoritative CRDT and flushes both sides.
 * Returns the fresh projection, or `null` if the document does not exist / is
 * trashed. Enforces write access (E5).
 */
export async function applyBodyCommand(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	mutate: BodyMutation,
	opts?: BodyCommandOptions
): Promise<ProjectedBody | null> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});

	const [currentRow] = await db
		.select({ deletedAt: documents.deletedAt })
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.teamId, actor.teamId)))
		.limit(1);
	if (!currentRow || currentRow.deletedAt) return null;

	// Imported before the sync transact callback (it cannot await inside).
	const ypm = await import('y-prosemirror');
	const Y = await import('yjs');
	const schema = getEditorSchema();

	const server = opts?.server ?? getCollaborationServer();
	const conn = await server.hocuspocus.openDirectConnection(documentId);
	try {
		const live = conn.document;
		if (!live) throw new ValidationError('Body command produced no result');

		// Design v3 §4.4: everything under the document's save mutex, like the
		// store hook, so the two never write this body at the same time.
		const committed = await live.saveMutex.runExclusive(async () => {
			const loggedSV = await settleEditorChanges(db, actor.teamId, documentId, live);
			// No await from here to the snapshot: see `settleEditorChanges`.
			return applyAndCommit(db, actor, documentId, live, mutate, {
				Y,
				ypm,
				schema,
				origin: opts?.origin ?? 'rest',
				loggedSV,
			});
		});

		if (!committed) return null;
		await publishPortChange(db, actor, documentId, committed.result);

		// Bound the replay window: snapshot once enough deltas have accrued.
		// Best-effort — the write is already committed above.
		try {
			await maybeCreateSnapshot(db, documentId, actor.teamId);
		} catch (err) {
			logger.error('Failed to create history snapshot after body command', {
				documentId,
				error: err,
			});
		}
		return committed.projected;
	} finally {
		await conn.disconnect();
	}
}

/** Rounds `settleEditorChanges` waits for the editors to pause before it gives up. */
const MAX_SETTLE_ROUNDS = 5;

/**
 * Commits editor changes that arrived before this command through the store
 * path, credited to their authors, then reads the history log's state vector.
 * Repeats while editors keep sending during those awaits, so that it returns
 * with nothing of theirs uncommitted. The caller applies the mutation and takes
 * the snapshot right after, without an await, so no editor change lands in the
 * port's commit under the API actor (review 3, finding C).
 *
 * Hocuspocus records an update's author (`onChange`) in the microtask after it
 * applies the update, so the check after each await sees every update applied
 * before it.
 */
async function settleEditorChanges(
	db: DbOrTx,
	teamId: string,
	documentId: string,
	live: YDoc
): Promise<Uint8Array | null> {
	for (let round = 0; round < MAX_SETTLE_ROUNDS; round++) {
		if (hasPendingAuthors(documentId)) {
			await storeCollabDocument(db, { documentName: documentId, document: live });
		}
		const loggedSV = await getLoggedStateVector(db, documentId, teamId);
		if (!hasPendingAuthors(documentId)) return loggedSV;
	}
	// Editors never paused, or their changes could not be stored: the port
	// does not write over them. The caller may retry.
	throw new InfrastructureError('db', {
		message: 'Document has editor changes that could not be committed first',
	});
}

/**
 * Side effects of a port change: mention pings (decision E3). The surfaces
 * (MCP, REST v1) fire the webhook and the reader fan-out themselves.
 */
async function publishPortChange(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	result: BodyCommitResult
): Promise<void> {
	try {
		await publishBodyChanged(db, {
			documentId,
			teamId: actor.teamId,
			result,
			authorUserIds: [actor.userId],
			origin: 'port',
		});
	} catch (err) {
		logger.error('Side effects of a body command failed', { documentId, error: err });
	}
}

/**
 * Applies the mutation to the live document and commits it. If the commit
 * fails, exactly this mutation is undone: left in the document, the next store
 * would commit it as an editor change, credited to whoever edited last, while
 * the caller was told the write failed (review finding 2). The undo tracks only
 * this command's transaction, so editor changes that arrived meanwhile stay.
 */
async function applyAndCommit(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	live: YDoc,
	mutate: BodyMutation,
	ctx: {
		Y: typeof import('yjs');
		ypm: typeof YProsemirror;
		schema: Schema;
		origin: DocumentUpdateOrigin;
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
		live.transact(() => applyContentToYDoc(live, ctx.ypm, ctx.schema, mutate), portOrigin);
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
async function commitPortWrite(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	write: { snapshot: BodySnapshot; historyDelta: Buffer; origin: DocumentUpdateOrigin }
): Promise<{ projected: ProjectedBody; result: BodyCommitResult; snapshot: BodySnapshot } | null> {
	const { snapshot, historyDelta, origin } = write;
	try {
		return await commitPortTransaction(db, actor, documentId, snapshot, historyDelta, origin);
	} catch (err) {
		// The history insert's parameters are the Yjs update (review 3, finding D).
		throw redactDbError('Body command commit', err);
	}
}

function commitPortTransaction(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	snapshot: BodySnapshot,
	historyDelta: Buffer,
	origin: DocumentUpdateOrigin
): Promise<{ projected: ProjectedBody; result: BodyCommitResult; snapshot: BodySnapshot } | null> {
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
		if (result.changed) await recordPortHistory(tx, actor, documentId, historyDelta, origin);
		return { projected: snapshot.projected, result, snapshot };
	});
}

/** Appends the port's delta to the history log (Option C), exact author and origin. */
async function recordPortHistory(
	tx: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	update: Buffer,
	origin: DocumentUpdateOrigin
): Promise<void> {
	const appendRes = await appendDocumentUpdate(tx, {
		documentId,
		teamId: actor.teamId,
		update,
		authorUserId: actor.userId,
		origin,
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

/** Replaces the entire body with the given ProseMirror JSON. */
export function replaceDocumentBody(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	content: DocJson,
	opts?: BodyCommandOptions
): Promise<ProjectedBody | null> {
	return applyBodyCommand(
		db,
		actor,
		documentId,
		(current) => replaceContent(current, content),
		opts
	);
}

/** Appends a Markdown fragment to the end of the body. */
export function appendMarkdownToBody(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	markdown: string,
	opts?: BodyCommandOptions
): Promise<ProjectedBody | null> {
	const chunk = markdownToTiptapJson(markdown) as DocJson;
	return applyBodyCommand(
		db,
		actor,
		documentId,
		(current) => appendContent(current, chunk),
		opts
	);
}

/** Prepends a Markdown fragment to the start of the body. */
export function prependMarkdownToBody(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	markdown: string,
	opts?: BodyCommandOptions
): Promise<ProjectedBody | null> {
	const chunk = markdownToTiptapJson(markdown) as DocJson;
	return applyBodyCommand(
		db,
		actor,
		documentId,
		(current) => prependContent(current, chunk),
		opts
	);
}

/**
 * Inserts a Markdown fragment after the matched heading. Throws
 * {@link HeadingNotFoundError} when no heading matches.
 */
export function insertMarkdownAfterHeading(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	heading: string,
	markdown: string,
	opts?: BodyCommandOptions
): Promise<ProjectedBody | null> {
	const chunk = markdownToTiptapJson(markdown) as DocJson;
	return applyBodyCommand(
		db,
		actor,
		documentId,
		(current) => insertAfterHeadingContent(current, heading, chunk),
		opts
	);
}

/**
 * MCP-B: replaces `oldStr` with `newStr` by anchor. The transform runs against
 * the LIVE CRDT state, so it sees unsaved editor keystrokes too — a vanished
 * anchor therefore means a real conflict, and the patch refuses rather than
 * overwriting. Throws the `PatchAnchor*` errors from document-body-patch.
 */
export function patchDocumentBody(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	oldStr: string,
	newStr: string,
	opts?: BodyCommandOptions & { replaceAll?: boolean }
): Promise<ProjectedBody | null> {
	return applyBodyCommand(
		db,
		actor,
		documentId,
		(current) => patchContent(current, oldStr, newStr, { replaceAll: opts?.replaceAll }),
		opts
	);
}
