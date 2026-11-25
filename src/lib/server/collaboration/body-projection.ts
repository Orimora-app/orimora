/**
 * Yjs-side body helpers (see `audit/2026-06-27-mcp-collab-write-yjs-design.md`,
 * §6 Stufe 1/2). The Yjs CRDT (`yjs_documents.state`) is the authoritative body;
 * `documents.content`/`text` is a projection derived from it. This module derives
 * that projection from the CRDT and persists the binary state. Writing the
 * projection into `documents.content` is a documents-domain concern and lives in
 * `services/documents.ts` (`persistContent`) — collaboration depends on services,
 * not the other way round.
 */
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { yjsDocuments } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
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
