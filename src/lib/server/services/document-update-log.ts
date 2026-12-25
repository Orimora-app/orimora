/**
 * Appending to the collaborative-history log (Option C): one row per persisted
 * body change, with its author, the surface it came from and the credential
 * that acted. Reading, replaying and compacting the log live in
 * `document-history.ts`; this module is the only place that inserts into it.
 */
import { eq } from 'drizzle-orm';
import {
	documentSnapshots,
	documentUpdates,
	documentUpdateAuthors,
	type DocumentUpdateActor,
	type DocumentUpdateOrigin,
} from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { config } from '#lib/server/config.ts';
import { checkYjsStateSize } from '#lib/server/collaboration/yjs-state-size-guard.ts';
import type { ValidatedApiKey } from './api-keys';

export interface AppendUpdateInput {
	documentId: string;
	teamId: string;
	/** The Yjs update (delta), or a merged author-burst (`Y.mergeUpdates`). */
	update: Buffer;
	/** Authenticated author; null only for system/import origins. Never client-supplied. */
	authorUserId: string | null;
	origin: DocumentUpdateOrigin;
	/** The credential that acted for the author; omitted for system writes. */
	actor?: DocumentUpdateActor;
	/**
	 * Everyone whose changes the update holds, when more than `authorUserId`
	 * alone: the editor's save window. The author is always recorded with them.
	 */
	coAuthorUserIds?: readonly string[];
}

/**
 * The history-log actor for a request's credential: `null` is a browser
 * session, otherwise the API key or, for an MCP OAuth token, its client.
 */
export function documentUpdateActorFor(credential: ValidatedApiKey | null): DocumentUpdateActor {
	if (!credential) return { kind: 'session', ref: null };
	if (credential.oauthClientId !== undefined) {
		return { kind: 'oauth', ref: credential.oauthClientId };
	}
	return { kind: 'api_key', ref: credential.id };
}

export type AppendUpdateResult =
	| { ok: true; seq: number }
	| { ok: false; reason: 'too_large'; limit: number }
	| { ok: false; reason: 'invalid' };

/**
 * Appends one update to the history log. Two boundary checks before persisting
 * (T-C-4 / T-C-8): size-guarded with the same ceiling as the collab state, and
 * validated as a decodable Yjs update so a malformed delta is rejected here rather
 * than breaking reconstruction later. Returns the assigned `seq`, or a failure
 * reason so the caller can decide (capture skips + surfaces; the Port fails the
 * write on `invalid`).
 */
export async function appendDocumentUpdate(
	db: DbOrTx,
	input: AppendUpdateInput
): Promise<AppendUpdateResult> {
	const sizeCheck = checkYjsStateSize(input.update, config.collabMaxYjsStateBytes);
	if (!sizeCheck.ok) return { ok: false, reason: 'too_large', limit: sizeCheck.limit };

	// Integrity check (T-C-8): reject bytes that are not a decodable Yjs update.
	const Y = await import('yjs');
	try {
		Y.decodeUpdate(input.update);
	} catch {
		return { ok: false, reason: 'invalid' };
	}

	const row = firstRowOrThrow(
		await db
			.insert(documentUpdates)
			.values({
				documentId: input.documentId,
				teamId: input.teamId,
				authorUserId: input.authorUserId,
				origin: input.origin,
				actorKind: input.actor?.kind ?? null,
				actorRef: input.actor?.ref ?? null,
				update: input.update,
			})
			.returning({ id: documentUpdates.id, seq: documentUpdates.seq }),
		'appendDocumentUpdate'
	);
	const authors = new Set(input.coAuthorUserIds ?? []);
	if (input.authorUserId) authors.add(input.authorUserId);
	if (authors.size > 0) {
		await db
			.insert(documentUpdateAuthors)
			.values([...authors].map((userId) => ({ updateId: row.id, userId })));
	}
	return { ok: true, seq: row.seq };
}

/**
 * Whether the log holds anything for the document: an update, or a snapshot
 * left behind after compaction pruned the updates under it.
 */
export async function hasDocumentHistory(db: DbOrTx, documentId: string): Promise<boolean> {
	const [update] = await db
		.select({ seq: documentUpdates.seq })
		.from(documentUpdates)
		.where(eq(documentUpdates.documentId, documentId))
		.limit(1);
	if (update) return true;
	const [snapshot] = await db
		.select({ upToSeq: documentSnapshots.upToSeq })
		.from(documentSnapshots)
		.where(eq(documentSnapshots.documentId, documentId))
		.limit(1);
	return snapshot !== undefined;
}
