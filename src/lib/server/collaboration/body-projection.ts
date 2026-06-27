/**
 * Body projection layer (see `audit/2026-06-27-mcp-collab-write-yjs-design.md`,
 * §6 Stufe 1/2). The Yjs CRDT (`yjs_documents.state`) is the authoritative body;
 * `documents.content`/`text` is a projection derived from it. This module is the
 * single place that derives that projection and that persists either side, so the
 * collab store hook, the legacy mirror and the Body-Command Port all go through
 * the same writers instead of hand-rolling the SQL each.
 *
 * It deliberately does NOT touch `revision`, snapshots or backlinks — those are
 * document metadata owned by `recordContentUpdate` in the documents service.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '$lib/server/db';
import { documents, yjsDocuments } from '$lib/server/db/schema';
import { config } from '$lib/server/config';
import { tiptapJsonToPlainText } from '$lib/utils/markdown';
import { checkYjsStateSize, type YjsStateSizeCheck } from './yjs-state-size-guard';

/** The two projected columns kept in sync with the CRDT body. */
export interface ProjectedBody {
	content: Record<string, unknown>;
	text: string;
}

/** Derives the projected body from a live Y.Doc (used by the store mirror). */
export async function deriveContentFromYDoc(ydoc: YDoc): Promise<ProjectedBody> {
	const { yDocToProsemirrorJSON } = await import('y-prosemirror');
	const content = yDocToProsemirrorJSON(ydoc, 'prosemirror');
	return { content, text: tiptapJsonToPlainText(content) };
}

/** Derives the projected body from already-materialised ProseMirror JSON. */
export function deriveContentFromJSON(content: Record<string, unknown>): ProjectedBody {
	return { content, text: tiptapJsonToPlainText(content) };
}

/**
 * Writes the projected body into `documents.content`/`text` — and nothing else.
 * The ONLY writer of those columns (store mirror + Body-Command Port both call
 * here), so the read projection never diverges through a second code path.
 */
export async function persistContent(
	db: DbOrTx,
	documentId: string,
	projected: ProjectedBody
): Promise<void> {
	await db
		.update(documents)
		.set({ content: projected.content, text: projected.text, updatedAt: new Date() })
		.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)));
}

/**
 * Upserts the binary CRDT state into `yjs_documents`, guarded by the same size
 * ceiling as the collab store hook (F-07-004). Returns the size check so callers
 * can decide what an oversize state means: the store hook drops the update, the
 * Body-Command Port turns it into a hard error.
 */
export async function persistYState(
	db: DbOrTx,
	documentId: string,
	state: Buffer
): Promise<YjsStateSizeCheck> {
	const sizeCheck = checkYjsStateSize(state, config.collabMaxYjsStateBytes);
	if (!sizeCheck.ok) return sizeCheck;
	await db
		.insert(yjsDocuments)
		.values({ documentId, state, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: yjsDocuments.documentId,
			set: { state, updatedAt: new Date() },
		});
	return sizeCheck;
}
