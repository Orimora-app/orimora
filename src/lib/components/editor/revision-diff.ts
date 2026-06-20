/**
 * Revision diff — pure, DOM-free types + logic.
 *
 * The diff engine is content-based, not revision-specific: it compares two
 * Markdown payloads into inline parts. Today the source is two revisions of one
 * document; a future "compare two documents" feature can reuse the same shape
 * (see audit/2026-06-20-doc-panels-unify-grid-refactor.md). Keep this module
 * source-agnostic. The reactive/fetch glue lives in `revision-diff.svelte.ts`.
 */

export type RevisionInlinePart = { kind: 'equal' | 'add' | 'remove'; text: string };

/** Which two revisions to diff, and whether the diff view is requested. */
export interface RevisionDiffSelection {
	highlightChanges: boolean;
	selectedRevisionId: string | null;
	headRevisionId: string | null;
}

export interface RevisionDiffMeta {
	authorName: string | null;
	createdAt: string;
}

export interface RevisionDiffFromTo {
	from: number;
	to: number;
	fromMeta?: RevisionDiffMeta;
	toMeta?: RevisionDiffMeta;
}

export interface RevisionDiffResult {
	parts: RevisionInlinePart[];
	fromTo: RevisionDiffFromTo | null;
	markdownPair: { from: string; to: string } | null;
}

/** Raw `/api/documents.revisionDiff` response shape. */
export interface RevisionDiffApiResponse {
	ok: boolean;
	error?: string;
	data?: {
		parts?: unknown;
		from?: { revision: number; authorName: string | null; createdAt: string };
		to?: { revision: number; authorName: string | null; createdAt: string };
		fromMarkdown?: string;
		toMarkdown?: string;
	};
}

/**
 * True when the selection describes a renderable diff: highlighting is on and two
 * *distinct* revisions are chosen. Drives both the diff layer and the editor
 * remount in the page.
 */
export function isDiffActive(sel: RevisionDiffSelection): boolean {
	return (
		sel.highlightChanges &&
		sel.selectedRevisionId !== null &&
		sel.headRevisionId !== null &&
		sel.selectedRevisionId !== sel.headRevisionId
	);
}

/**
 * Parse the diff response into renderable state. Throws on a non-ok HTTP status,
 * an `ok: false` body, or a malformed `parts` array — the caller surfaces the
 * message. `fromTo`/`markdownPair` are only populated when both endpoints are
 * present (mirrors the server contract).
 */
export function parseRevisionDiffResponse(
	httpOk: boolean,
	status: number,
	json: RevisionDiffApiResponse
): RevisionDiffResult {
	if (!httpOk || !json.ok) {
		throw new Error(json.error ?? `HTTP ${status}`);
	}
	const parts = json.data?.parts;
	if (!Array.isArray(parts)) {
		throw new Error('Invalid diff response');
	}
	const hasBoth = !!json.data?.from && !!json.data?.to;
	const fromTo: RevisionDiffFromTo | null = hasBoth
		? {
				from: json.data!.from!.revision,
				to: json.data!.to!.revision,
				fromMeta: {
					authorName: json.data!.from!.authorName,
					createdAt: json.data!.from!.createdAt,
				},
				toMeta: {
					authorName: json.data!.to!.authorName,
					createdAt: json.data!.to!.createdAt,
				},
			}
		: null;
	const markdownPair = hasBoth
		? { from: json.data?.fromMarkdown ?? '', to: json.data?.toMarkdown ?? '' }
		: null;
	return { parts: parts as RevisionInlinePart[], fromTo, markdownPair };
}
