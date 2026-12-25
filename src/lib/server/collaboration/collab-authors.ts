/**
 * Who edited a loaded document since its last store (design v3, §4.4).
 *
 * Hocuspocus hands the store hook only the context of the connection that
 * sent the last update. Crediting that one user gave the change of everyone
 * else in the save window to them, and a passive tab that merely received
 * someone's edits could be credited too. Here every update is noted with its
 * own connection's user; the store takes the list for its window.
 *
 * Process-local, like the loaded documents themselves.
 */
import type { afterUnloadDocumentPayload, onChangePayload } from '@hocuspocus/server';

const pending = new Map<string, string[]>();

function userIdFrom(context: unknown): string | null {
	const id = (context as { user?: { id?: unknown } } | undefined)?.user?.id;
	return typeof id === 'string' ? id : null;
}

/** Records `userId` as the latest author of `documentName`. */
function noteAuthor(documentName: string, userId: string): void {
	const authors = (pending.get(documentName) ?? []).filter((id) => id !== userId);
	authors.push(userId);
	pending.set(documentName, authors);
}

/** Authors since the last call, oldest first, latest last; starts a new window. */
export function takeAuthors(documentName: string): string[] {
	const authors = pending.get(documentName) ?? [];
	pending.delete(documentName);
	return authors;
}

/** Puts authors back after a failed store, ahead of anyone who edited since. */
export function restoreAuthors(documentName: string, authors: readonly string[]): void {
	const newer = pending.get(documentName) ?? [];
	pending.set(documentName, [...authors.filter((id) => !newer.includes(id)), ...newer]);
}

/** Whether anyone edited `documentName` since its last store. */
export function hasPendingAuthors(documentName: string): boolean {
	return (pending.get(documentName)?.length ?? 0) > 0;
}

export function forgetAuthors(documentName: string): void {
	pending.delete(documentName);
	owedHistory.delete(documentName);
}

/**
 * Documents whose body is stored but whose history entry is not, with the
 * authors that entry must still name. Kept apart from {@link pending}: those
 * authors were already credited for their change (points, notifications), and
 * putting them back there would credit them again for someone else's.
 */
const owedHistory = new Map<string, string[]>();

/** Marks `documentName`'s history entry as owed to `authors` (may be nobody known). */
export function oweHistoryAuthors(documentName: string, authors: readonly string[]): void {
	const known = owedHistory.get(documentName) ?? [];
	owedHistory.set(documentName, [...known, ...authors.filter((id) => !known.includes(id))]);
}

/** The authors an owed history entry must name, oldest first; `null` when none is owed. */
export function takeOwedHistoryAuthors(documentName: string): string[] | null {
	const authors = owedHistory.get(documentName) ?? null;
	owedHistory.delete(documentName);
	return authors;
}

/**
 * Whether the editors still have something to be stored: an edit since the
 * last store, or a history entry for one already stored. A body command waits
 * for both, or it would log their text as its own (`settleEditorChanges`).
 */
export function hasUnsettledEditorWork(documentName: string): boolean {
	return hasPendingAuthors(documentName) || owedHistory.has(documentName);
}

/** Hocuspocus hooks that keep the list; registered on every collab server. */
export const collabAuthorHooks = {
	async onChange(data: Pick<onChangePayload, 'documentName' | 'context'>): Promise<void> {
		const userId = userIdFrom(data.context);
		if (userId) noteAuthor(data.documentName, userId);
	},
	async afterUnloadDocument(
		data: Pick<afterUnloadDocumentPayload, 'documentName'>
	): Promise<void> {
		forgetAuthors(data.documentName);
	},
};
