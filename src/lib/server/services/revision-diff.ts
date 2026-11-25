import { diffLines, diffWordsWithSpace } from 'diff';
import { tiptapJsonToMarkdown, tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

/**
 * Single string used for revision diffs: stored title (often not in JSON body) + body text.
 * Falls back to plain text when the Markdown serializer returns nothing (empty editor, unsupported nodes).
 */
export function serializeRevisionSnapshotForDiff(
	title: string | null,
	content: object | null | undefined
): string {
	let body = tiptapJsonToMarkdown(content ?? {}).trim();
	if (!body) {
		body = tiptapJsonToPlainText(content ?? {}).trim();
	}
	const t = (title ?? '').trim();
	if (t) {
		const titleLine = `Title: ${t}`;
		if (!body) return titleLine;
		return `${titleLine}\n\n${body}`;
	}
	return body || '(Empty document)';
}

export type RevisionDiffLineKind = 'add' | 'remove' | 'same';

export interface RevisionDiffLine {
	kind: RevisionDiffLineKind;
	text: string;
}

export type InlineDiffPartKind = 'equal' | 'add' | 'remove';

export interface InlineDiffPart {
	kind: InlineDiffPartKind;
	text: string;
}

/**
 * Line-based diff of two Markdown strings (from TipTap JSON via {@link tiptapJsonToMarkdown}).
 */
export function diffMarkdownToLines(fromMd: string, toMd: string): RevisionDiffLine[] {
	const parts = diffLines(fromMd, toMd);
	const lines: RevisionDiffLine[] = [];

	for (const part of parts) {
		const kind: RevisionDiffLineKind = part.added ? 'add' : part.removed ? 'remove' : 'same';
		const raw = part.value.endsWith('\n') ? part.value.slice(0, -1) : part.value;
		const segments = raw.length === 0 && part.value.includes('\n') ? [''] : raw.split('\n');
		for (const text of segments) {
			lines.push({ kind, text });
		}
	}

	return lines;
}

/**
 * Word-level diff for inline highlighting (Outline-style) on Markdown source text.
 */
export function diffMarkdownToInlineParts(fromMd: string, toMd: string): InlineDiffPart[] {
	const raw = diffWordsWithSpace(fromMd, toMd);
	const out: InlineDiffPart[] = [];
	for (const p of raw) {
		if (p.added) out.push({ kind: 'add', text: p.value });
		else if (p.removed) out.push({ kind: 'remove', text: p.value });
		else out.push({ kind: 'equal', text: p.value });
	}
	return out;
}

/**
 * Line-based diff of two TipTap JSON snapshots (via Markdown serialization).
 */
export function diffTipTapJsonToLines(
	fromContent: object | null | undefined,
	toContent: object | null | undefined
): RevisionDiffLine[] {
	const fromMd = tiptapJsonToMarkdown(fromContent ?? {});
	const toMd = tiptapJsonToMarkdown(toContent ?? {});
	return diffMarkdownToLines(fromMd, toMd);
}

/**
 * Inline word diff of two TipTap JSON snapshots.
 */
export function diffTipTapJsonToInlineParts(
	fromContent: object | null | undefined,
	toContent: object | null | undefined
): InlineDiffPart[] {
	const fromMd = tiptapJsonToMarkdown(fromContent ?? {});
	const toMd = tiptapJsonToMarkdown(toContent ?? {});
	return diffMarkdownToInlineParts(fromMd, toMd);
}
