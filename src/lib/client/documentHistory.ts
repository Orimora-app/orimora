/**
 * Client for the collaborative-history endpoints (Option C, Phase 7). One place
 * owns the URLs + the `{ ok, data, error }` envelope so the history UI stays DRY.
 * Each call returns the `data` payload or throws an `Error` with the server message.
 */
import type { RevisionDiffLine, InlineDiffPart } from '$lib/server/services/revision-diff';

/** A blame/timeline entry (dates arrive as ISO strings over JSON). */
export interface HistoryEntry {
	fromSeq: number;
	toSeq: number;
	authorUserId: string | null;
	authorName: string | null;
	origin: 'editor' | 'mcp' | 'rest' | 'restore' | 'import' | 'system';
	startedAt: string;
	endedAt: string;
	updateCount: number;
}

export interface HistoryCheckpoint {
	id: string;
	label: string;
	atSeq: number;
	createdAt: string;
}

export type HistoryDiff =
	| { view: 'lines'; lines: RevisionDiffLine[] }
	| { view: 'inline'; parts: InlineDiffPart[]; fromMarkdown: string; toMarkdown: string };

async function unwrap<T>(res: Response, fallback: string): Promise<T> {
	const json = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: T; error?: string };
	if (!res.ok || !json.ok) throw new Error(json.error ?? fallback);
	return json.data as T;
}

async function post<T>(url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	return unwrap<T>(res, fallback);
}

export async function getHistory(documentId: string): Promise<HistoryEntry[]> {
	const res = await fetch(`/api/documents.history?id=${encodeURIComponent(documentId)}`);
	return unwrap(res, 'Could not load history');
}

export async function getHistoryDiff(
	documentId: string,
	fromSeq: number,
	toSeq: number,
	view: 'lines' | 'inline' = 'lines'
): Promise<HistoryDiff> {
	const q = new URLSearchParams({
		id: documentId,
		fromSeq: String(fromSeq),
		toSeq: String(toSeq),
		view,
	});
	const res = await fetch(`/api/documents.historyDiff?${q}`);
	return unwrap(res, 'Could not load diff');
}

export async function listCheckpoints(documentId: string): Promise<HistoryCheckpoint[]> {
	const res = await fetch(`/api/documents.checkpoints?id=${encodeURIComponent(documentId)}`);
	return unwrap(res, 'Could not load checkpoints');
}

export function createCheckpoint(documentId: string, label: string): Promise<HistoryCheckpoint> {
	return post(
		'/api/documents.checkpoint.create',
		{ documentId, label },
		'Could not create checkpoint'
	);
}

export function deleteCheckpoint(checkpointId: string): Promise<{ deleted: boolean }> {
	return post(
		'/api/documents.checkpoint.delete',
		{ checkpointId },
		'Could not delete checkpoint'
	);
}

export function restoreToSeq(documentId: string, toSeq: number): Promise<{ restored: boolean }> {
	return post('/api/documents.historyRestore', { documentId, toSeq }, 'Could not restore');
}

export function restoreToCheckpoint(checkpointId: string): Promise<{ restored: boolean }> {
	return post('/api/documents.historyRestore', { checkpointId }, 'Could not restore');
}
