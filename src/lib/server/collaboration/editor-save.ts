/**
 * Editor save (`POST /api/documents.update` with a body). The Yjs CRDT in
 * `yjs_documents.state` is the authoritative body as soon as it exists;
 * `documents.content`/`text` is its projection. The editor client still posts
 * its own copy of the body on a debounce, and that copy can be stale or come
 * from a tab that lost its collab socket — writing it would make the projection
 * diverge from the CRDT until the next store overwrites it again.
 *
 * So once a Yjs state exists the client body is DISCARDED: the projection is
 * refreshed from the live Y.Doc (when the document is loaded) and the save's
 * metadata (revision, modifier, backlinks) is computed on that authoritative
 * content. Without a Yjs state there is no CRDT to diverge from and the save
 * behaves as before.
 *
 * Lives in the collaboration layer because it needs the Hocuspocus authority;
 * services must not depend on collaboration.
 */
import type { Server } from '@hocuspocus/server';
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '$lib/server/db';
import { documents } from '$lib/server/db/schema';
import { assertResourceAccess, type ServiceActor } from '$lib/server/services/access-control';
import {
	recordContentUpdate,
	saveDocumentContent,
	stableStringify,
	type ContentUpdateResult,
} from '$lib/server/services/documents';
import { hasCollabState } from './collab-state';
import { getCollaborationServer, mirrorYStateToDocumentContent } from './hocuspocus';

/** Per-call options; `server` injects the collaboration authority (tests). */
export interface EditorSaveOptions {
	server?: Server;
}

export interface EditorSaveResult extends ContentUpdateResult {
	/** Whether the authoritative body differs from the projection before this save. */
	contentChanged: boolean;
	/**
	 * The body this save's metadata was computed on: the client body without a
	 * Yjs state, otherwise the projection of the CRDT. Callers must derive
	 * content side effects (mention pings) from this, never from the request.
	 */
	content: unknown;
}

/** `documents.content` is untyped jsonb; the backlink reindex wants an object. */
function asObject(value: unknown): object {
	return typeof value === 'object' && value !== null ? value : {};
}

async function readProjection(
	db: DbOrTx,
	actor: ServiceActor,
	id: string
): Promise<{ content: unknown } | undefined> {
	const [row] = await db
		.select({ content: documents.content })
		.from(documents)
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	return row;
}

/**
 * Persists an editor save. Returns `null` when the document does not exist in
 * the actor's team or is trashed; throws `AccessDeniedError` without write
 * access.
 */
export async function saveEditorBody(
	db: DbOrTx,
	actor: ServiceActor,
	id: string,
	content: Record<string, unknown>,
	text: string,
	opts?: EditorSaveOptions
): Promise<EditorSaveResult | null> {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	if (!(await hasCollabState(db, id))) {
		const updated = await saveDocumentContent(db, actor, id, content, text);
		return updated ? { ...updated, content } : null;
	}

	const server = opts?.server ?? getCollaborationServer();
	return db.transaction(async (tx) => {
		const before = await readProjection(tx, actor, id);
		if (!before) return null;

		// Loaded → the live Y.Doc may be ahead of the last store; project it with
		// the mirror's own writer so both paths produce the same column. Not loaded
		// → the last store already mirrored the CRDT, the column stays untouched.
		const live = server.hocuspocus.documents.get(id);
		let authoritative = before.content;
		if (live) {
			await mirrorYStateToDocumentContent(tx, id, live);
			authoritative = (await readProjection(tx, actor, id))?.content ?? null;
		}

		const updated = await recordContentUpdate(tx, actor, id, asObject(authoritative));
		if (!updated) return null;
		return {
			...updated,
			contentChanged: stableStringify(before.content) !== stableStringify(authoritative),
			content: authoritative,
		};
	});
}
