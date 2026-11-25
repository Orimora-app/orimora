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
import { persistContent, recordContentUpdate } from '#lib/server/services/documents.ts';
import {
	appendDocumentUpdate,
	getLoggedStateVector,
	maybeCreateSnapshot,
} from '#lib/server/services/document-history.ts';
import { logger } from '#lib/server/logger.ts';
import type { DocumentUpdateOrigin } from '#lib/server/db/schema/index.ts';
import { ValidationError } from '#lib/server/errors.ts';
import { patchContent } from './document-body-patch';
import { getCollaborationServer } from './hocuspocus';
import { deriveContentFromJSON, persistYState, type ProjectedBody } from './body-projection';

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

	// History delta must be relative to what is already LOGGED (not the doc's
	// loaded base), so the log stays self-contained: `null` → this is the first
	// entry, record the full genesis state; else record only the new delta.
	const loggedSV = await getLoggedStateVector(db, documentId, actor.teamId);

	const server = opts?.server ?? getCollaborationServer();
	const conn = await server.hocuspocus.openDirectConnection(documentId);
	let projected: ProjectedBody | undefined;
	let stateBuf: Buffer | undefined;
	let deltaBuf: Buffer | undefined;
	try {
		await conn.transact((doc) => {
			projected = applyContentToYDoc(doc, ypm, schema, mutate);
			stateBuf = Buffer.from(Y.encodeStateAsUpdate(doc));
			// Delta vs the logged cumulative state (full genesis state if log empty).
			deltaBuf = Buffer.from(
				loggedSV ? Y.encodeStateAsUpdate(doc, loggedSV) : Y.encodeStateAsUpdate(doc)
			);
		});
		if (!projected || !stateBuf || !deltaBuf) {
			throw new ValidationError('Body command produced no result');
		}

		// Dual-flush (E1), fully atomic: the CRDT state, the content projection, the
		// revision bump and the history append all commit together in ONE transaction
		// (L-AUDIT-1 / A-02). persistYState runs INSIDE the tx so a later failure rolls
		// back the yjs_documents write too — no partial-apply window where the CRDT
		// state is ahead of `documents.content` and the history log.
		const projectedBody = projected;
		const historyDelta = deltaBuf;
		const persistedState = stateBuf;
		await db.transaction(async (tx) => {
			const sizeCheck = await persistYState(tx, documentId, persistedState);
			if (!sizeCheck.ok) {
				throw new ValidationError(
					`Document body exceeds the ${sizeCheck.limit}-byte collaborative state limit`
				);
			}
			// Content via the projection writer (single owner) — fresh for C6 — then
			// the metadata bump on the same tx.
			await persistContent(tx, documentId, projectedBody.content, projectedBody.text);
			await recordContentUpdate(tx, actor, documentId, projectedBody.content);
			// Collaborative history (Option C): record this external write as an
			// attributed delta. Exact author (the actor) + origin — no double-count
			// (the editor store-hook capture coordinates via the shared SV cursor).
			const appendRes = await appendDocumentUpdate(tx, {
				documentId,
				teamId: actor.teamId,
				update: historyDelta,
				authorUserId: actor.userId,
				origin: opts?.origin ?? 'rest',
			});
			if (!appendRes.ok) {
				if (appendRes.reason === 'invalid') {
					// An undecodable delta is an internal bug — fail the whole write
					// (rolls back state+content+metadata) rather than persist a change
					// we cannot record in history.
					throw new ValidationError('Body command produced an invalid history update');
				}
				// too_large (M-4): the write is valid but exceeds the history size
				// limit. Keep the write; surface the dropped-history gap for alerting
				// instead of losing it silently.
				logger.error(
					'External body write exceeds the history size limit — persisted but NOT recorded in history',
					{ documentId, origin: opts?.origin ?? 'rest', limitBytes: appendRes.limit }
				);
			}
		});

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
	} finally {
		await conn.disconnect();
	}

	return projected;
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
