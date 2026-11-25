/**
 * Stage 0 guard for external body writes (see
 * `audit/2026-06-27-mcp-collab-write-yjs-design.md`, §6 Stufe 0 / E4).
 *
 * A document gains collaborative state the moment it is opened in the realtime
 * editor: Hocuspocus persists a binary Yjs CRDT row in `yjs_documents`, which
 * from then on is authoritative for the body — `loadCollabInitialState` prefers
 * it over `documents.content`, and the store hook mirrors the CRDT back onto
 * `documents.content` on every persist cycle.
 *
 * External, non-editor body writes (MCP tools, REST v1 / Obsidian) only write
 * `documents.content`; on a collaborative document they are invisible and get
 * silently overwritten by the next mirror. Until the Body-Command Port (PR B)
 * routes these writers through the CRDT, they must refuse such writes with a
 * machine-readable error instead of losing data quietly.
 */
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { yjsDocuments } from '#lib/server/db/schema/index.ts';

/** Machine-readable error code returned by every guarded external write path. */
export const DOCUMENT_IS_COLLABORATIVE = 'DOCUMENT_IS_COLLABORATIVE';

/** Human-readable explanation paired with {@link DOCUMENT_IS_COLLABORATIVE}. */
export const DOCUMENT_IS_COLLABORATIVE_MESSAGE =
	'This document is open for realtime collaboration; writing its body through the API would be ' +
	'overwritten by the live editor and is temporarily blocked. Edit it in the app, or retry once ' +
	'collaborative writes are supported.';

/**
 * Returns true when the document has a persisted Yjs CRDT state row, i.e. the
 * editor owns its body and external `documents.content` writes are unsafe.
 */
export async function hasCollabState(db: DbOrTx, documentId: string): Promise<boolean> {
	const [row] = await db
		.select({ documentId: yjsDocuments.documentId })
		.from(yjsDocuments)
		.where(eq(yjsDocuments.documentId, documentId))
		.limit(1);
	return row !== undefined;
}
