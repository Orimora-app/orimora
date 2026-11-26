/**
 * The text a set of Yjs updates inserted, for a buffer that cannot be merged
 * any more (its document's state was rebuilt, design v3 §6.3, decision E5).
 *
 * A buffer holds only the updates typed locally, not the document they were
 * typed into, so the document cannot be reconstructed from it. What can be
 * recovered is what was typed: the strings the updates insert, in order.
 * Deletions and formatting are not represented.
 */
import * as Y from 'yjs';

export function unsentText(updates: readonly Uint8Array[]): string {
	const pieces: string[] = [];
	for (const update of updates) {
		for (const struct of Y.decodeUpdate(update).structs) {
			if (struct instanceof Y.Item && struct.content instanceof Y.ContentString) {
				pieces.push(struct.content.str);
			}
		}
	}
	return pieces.join('');
}
