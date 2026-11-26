/**
 * Tells a connecting editor the generation of the document's Yjs state (design
 * v3, §6.3), so its local buffer only ever merges into the state it came from.
 * The row exists once the document is loaded (`loadCollabInitialState` creates
 * it, also for an empty body).
 */
import { eq } from 'drizzle-orm';
import {
	createSnapshot,
	decodeStateVector,
	decodeUpdate,
	encodeSnapshot,
	encodeStateVectorFromUpdate,
} from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { yjsDocuments } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { COLLAB_GENERATION_MESSAGE } from '#lib/shared/collab-messages.ts';

/** The generation of `documentId`'s state, or `null` when it has none (not loaded, trashed). */
export async function getGeneration(db: DbOrTx, documentId: string): Promise<string | null> {
	return (await getStoredState(db, documentId))?.generation ?? null;
}

async function getStoredState(db: DbOrTx, documentId: string) {
	const [row] = await db
		.select({ generation: yjsDocuments.generation, state: yjsDocuments.state })
		.from(yjsDocuments)
		.where(eq(yjsDocuments.documentId, documentId))
		.limit(1);
	return row ?? null;
}

/** Hocuspocus `connected` step: send the generation to the new connection. */
export async function announceGeneration(
	db: DbOrTx,
	data: { documentName: string; connection: { sendStateless(payload: string): void } }
): Promise<void> {
	try {
		const stored = await getStoredState(db, data.documentName);
		if (!stored) return;
		// With what is stored already: changes a tab made and the server stored
		// while the tab was away are confirmed to it here, not never.
		data.connection.sendStateless(
			JSON.stringify({
				type: COLLAB_GENERATION_MESSAGE,
				generation: stored.generation,
				snapshot: Buffer.from(snapshotOfState(stored.state)).toString('base64'),
			})
		);
	} catch (err) {
		// Without a generation the editor runs without a local buffer; it still edits.
		logger.error('Could not announce the Yjs generation', {
			documentId: data.documentName,
			error: err,
		});
	}
}

/**
 * The Yjs snapshot (state vector and delete set) of a stored state. Built from
 * the encoded state: `encodeStateVectorFromUpdate` is exact here, because a
 * full state starts at clock 0 for every client.
 */
export function snapshotOfState(state: Uint8Array): Uint8Array {
	const { ds } = decodeUpdate(state);
	return encodeSnapshot(
		createSnapshot(ds, decodeStateVector(encodeStateVectorFromUpdate(state)))
	);
}
