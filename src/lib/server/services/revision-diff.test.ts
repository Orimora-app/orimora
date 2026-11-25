import { describe, it, expect, vi } from 'vitest';

vi.mock('#lib/utils/markdown.ts', () => ({
	tiptapJsonToMarkdown: (json: object) => {
		const j = json as { type?: string; content?: unknown[] };
		if (j?.type === 'doc' && (!j.content || j.content.length === 0)) return '';
		return JSON.stringify(json);
	},
	tiptapJsonToPlainText: () => '',
}));

import {
	diffTipTapJsonToLines,
	diffMarkdownToInlineParts,
	serializeRevisionSnapshotForDiff,
} from './revision-diff';

describe('diffMarkdownToInlineParts', () => {
	it('includes add kind when second string has extra words', () => {
		const parts = diffMarkdownToInlineParts('hello', 'hello world');
		expect(parts.some((p) => p.kind === 'add')).toBe(true);
	});

	it('includes remove kind when text is deleted', () => {
		const parts = diffMarkdownToInlineParts('hello world', 'hello');
		expect(parts.some((p) => p.kind === 'remove')).toBe(true);
	});
});

describe('serializeRevisionSnapshotForDiff', () => {
	it('includes stored title when JSON body serializes to empty markdown', () => {
		const emptyDoc = { type: 'doc', content: [] };
		expect(serializeRevisionSnapshotForDiff('Kurse', emptyDoc)).toContain('Title: Kurse');
	});

	it('produces differing strings when only titles differ', () => {
		const emptyDoc = { type: 'doc', content: [] };
		const a = serializeRevisionSnapshotForDiff('A', emptyDoc);
		const b = serializeRevisionSnapshotForDiff('B', emptyDoc);
		expect(a).not.toBe(b);
		const parts = diffMarkdownToInlineParts(a, b);
		expect(parts.some((p) => p.kind === 'add' || p.kind === 'remove')).toBe(true);
	});
});

describe('diffTipTapJsonToLines', () => {
	it('returns only same lines when serialized snapshots match', () => {
		const doc = { type: 'doc', content: [] };
		const lines = diffTipTapJsonToLines(doc, doc);
		expect(lines.every((l) => l.kind === 'same')).toBe(true);
	});

	it('reports add/remove when underlying markdown strings differ', () => {
		const lines = diffTipTapJsonToLines({ x: 1 }, { x: 2 });
		const hasChange = lines.some((l) => l.kind === 'add' || l.kind === 'remove');
		expect(hasChange).toBe(true);
	});
});
