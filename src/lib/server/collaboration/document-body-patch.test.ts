import { describe, it, expect } from 'vitest';
import {
	patchContent,
	PatchAnchorAmbiguousError,
	PatchAnchorNotFoundError,
	PatchAnchorUnsafeError,
	type DocJson,
} from './document-body-patch';

const text = (value: string, marks?: unknown[]) => ({
	type: 'text',
	text: value,
	...(marks ? { marks } : {}),
});
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const doc = (...content: unknown[]): DocJson => ({ type: 'doc', content });

/** All text of a document, blocks joined — handy for assertions. */
function plain(d: unknown): string {
	const out: string[] = [];
	const walk = (n: any) => {
		if (!n || typeof n !== 'object') return;
		if (typeof n.text === 'string') out.push(n.text);
		(n.content ?? []).forEach(walk);
	};
	walk(d);
	return out.join('');
}

describe('patchContent — inline replacement', () => {
	it('replaces a sentence inside a paragraph and leaves everything else intact', () => {
		const before = doc(para(text('Erster Absatz.')), para(text('Der alte Satz muss weg.')), {
			type: 'callout',
			attrs: { variant: 'info' },
			content: [para(text('Hinweis'))],
		});
		const after = patchContent(before, 'Der alte Satz muss weg.', 'Der neue Satz steht hier.');

		expect(plain(after)).toBe('Erster Absatz.Der neue Satz steht hier.Hinweis');
		// Untouched nodes are structurally identical (callout survives).
		expect((after.content as any[])[2]).toEqual((before.content as any[])[2]);
		// Input is never mutated.
		expect(plain(before)).toContain('Der alte Satz muss weg.');
	});

	it('preserves marks around the match and inherits marks at the match start', () => {
		const before = doc(para(text('Der '), text('wichtige', [{ type: 'bold' }]), text(' Satz')));
		const after = patchContent(before, 'wichtige', 'zentrale');

		const children = (after.content as any[])[0].content;
		expect(children).toEqual([
			{ type: 'text', text: 'Der ' },
			{ type: 'text', text: 'zentrale', marks: [{ type: 'bold' }] },
			{ type: 'text', text: ' Satz' },
		]);
	});

	it('replaces a partial word inside a marked run without losing the mark', () => {
		const before = doc(para(text('sehr wichtig heute', [{ type: 'italic' }])));
		const after = patchContent(before, 'wichtig', 'dringend');
		const children = (after.content as any[])[0].content;
		expect(children.every((c: any) => c.marks?.[0]?.type === 'italic')).toBe(true);
		expect(plain(after)).toBe('sehr dringend heute');
	});

	it('deletes text when newStr is empty (no empty text node is produced)', () => {
		const before = doc(para(text('Behalten. Löschen.')));
		const after = patchContent(before, ' Löschen.', '');
		expect(plain(after)).toBe('Behalten.');
		expect((after.content as any[])[0].content).toEqual([{ type: 'text', text: 'Behalten.' }]);
	});

	it('patches inside nested structures (list item, table cell) without touching the container', () => {
		const before = doc({
			type: 'bulletList',
			content: [{ type: 'listItem', content: [para(text('Punkt alt'))] }],
		});
		const after = patchContent(before, 'Punkt alt', 'Punkt neu');
		expect((after.content as any[])[0].type).toBe('bulletList');
		expect(plain(after)).toBe('Punkt neu');
	});

	it('matches headings by their text, not their Markdown syntax', () => {
		const before = doc({
			type: 'heading',
			attrs: { level: 2, id: 'x' },
			content: [text('Alte Überschrift')],
		});
		const after = patchContent(before, 'Alte Überschrift', 'Neue Überschrift');
		expect((after.content as any[])[0].attrs).toEqual({ level: 2, id: 'x' });
		expect(plain(after)).toBe('Neue Überschrift');
	});
});

describe('patchContent — conflict detection', () => {
	it('refuses when the anchor is gone (someone else changed the passage)', () => {
		const before = doc(para(text('Aktueller Text')));
		expect(() => patchContent(before, 'Veralteter Text', 'x')).toThrow(
			PatchAnchorNotFoundError
		);
	});

	it('refuses an ambiguous anchor and reports the count', () => {
		const before = doc(para(text('Wiederholung')), para(text('Wiederholung')));
		try {
			patchContent(before, 'Wiederholung', 'x');
			throw new Error('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(PatchAnchorAmbiguousError);
			expect((err as PatchAnchorAmbiguousError).matches).toBe(2);
		}
	});

	it('replaces every occurrence with replaceAll', () => {
		const before = doc(para(text('a X b')), para(text('c X d')));
		const after = patchContent(before, 'X', 'Y', { replaceAll: true });
		expect(plain(after)).toBe('a Y bc Y d');
	});

	it('rejects an empty anchor', () => {
		expect(() => patchContent(doc(para(text('x'))), '', 'y')).toThrow(PatchAnchorUnsafeError);
	});
});

describe('patchContent — safety around non-text nodes', () => {
	it('refuses an anchor that spans an inline math node', () => {
		const before = doc(
			para(text('Formel '), { type: 'inlineMath', attrs: { latex: 'x^2' } }, text(' Ende'))
		);
		expect(() => patchContent(before, 'Formel  Ende', 'weg')).toThrow(PatchAnchorUnsafeError);
	});

	it('refuses an anchor that spans a mention', () => {
		const before = doc(
			para(text('Hallo '), { type: 'mention', attrs: { id: 'u', label: 'S' } }, text(' du'))
		);
		expect(() => patchContent(before, 'Hallo  du', 'weg')).toThrow(PatchAnchorUnsafeError);
	});

	it('allows a match adjacent to (not spanning) a non-text node', () => {
		const before = doc(
			para(text('vorher '), { type: 'inlineMath', attrs: { latex: 'x' } }, text(' nachher'))
		);
		const after = patchContent(before, 'nachher', 'danach');
		const children = (after.content as any[])[0].content;
		expect(children.some((c: any) => c.type === 'inlineMath')).toBe(true);
		expect(plain(after)).toBe('vorher  danach');
	});
});

describe('patchContent — cross-block replacement', () => {
	it('deletes a blockquote when the anchor covers it fully', () => {
		const before = doc(
			para(text('davor')),
			{ type: 'blockquote', content: [para(text('Zitat weg'))] },
			para(text('danach'))
		);
		const after = patchContent(before, 'Zitat weg', '');
		// Single text block inside the quote → inline path empties it; the quote
		// itself stays. Covering both blocks is the cross-block case below.
		expect(plain(after)).toBe('davordanach');
	});

	it('replaces two adjacent paragraphs with new Markdown', () => {
		const before = doc(
			para(text('Absatz eins')),
			para(text('Absatz zwei')),
			para(text('drei'))
		);
		const after = patchContent(before, 'Absatz eins\n\nAbsatz zwei', '## Neu\n\nErsetzt');
		const types = (after.content as any[]).map((n) => n.type);
		expect(types).toEqual(['heading', 'paragraph', 'paragraph']);
		expect(plain(after)).toBe('NeuErsetztdrei');
	});

	it('deletes whole blocks when newStr is empty', () => {
		const before = doc(para(text('eins')), para(text('zwei')), para(text('drei')));
		const after = patchContent(before, 'eins\n\nzwei', '');
		expect((after.content as any[]).length).toBe(1);
		expect(plain(after)).toBe('drei');
	});

	it('refuses a cross-block anchor that only partially covers a block', () => {
		const before = doc(para(text('Absatz eins')), para(text('Absatz zwei')));
		expect(() => patchContent(before, 'eins\n\nAbsatz zwei', 'x')).toThrow(
			PatchAnchorUnsafeError
		);
	});
});

// Regression suite for the MCP-B critic pass. Every case here destroyed or
// mis-reported content before the fix — they are the reason the cross-block
// path now verifies coverage over the whole top-level span.
describe('patchContent — critic regressions', () => {
	const li = (...content: unknown[]) => ({ type: 'listItem', content });

	it('HOCH-1: does not wipe the rest of a list when the anchor covers two items', () => {
		const before = doc({
			type: 'bulletList',
			content: [1, 2, 3, 4, 5].map((n) => li(para(text(`Punkt ${n}`)))),
		});
		expect(() => patchContent(before, 'Punkt 1\n\nPunkt 2', 'zusammen')).toThrow(
			PatchAnchorUnsafeError
		);
		expect(plain(before)).toContain('Punkt 5');
	});

	it('HOCH-1: does not wipe a table when the anchor covers two cells', () => {
		const cell = (t: string) => ({ type: 'tableCell', attrs: {}, content: [para(text(t))] });
		const before = doc({
			type: 'table',
			content: [
				{ type: 'tableRow', content: [cell('A1'), cell('B1')] },
				{ type: 'tableRow', content: [cell('A2'), cell('B2')] },
			],
		});
		expect(() => patchContent(before, 'A1\n\nB1', 'X')).toThrow(PatchAnchorUnsafeError);
	});

	it('HOCH-1: does not swallow the rest of a callout', () => {
		const before = doc(
			{
				type: 'callout',
				attrs: { variant: 'info' },
				content: [para(text('erste Zeile')), para(text('WICHTIG behalten'))],
			},
			para(text('danach'))
		);
		expect(() => patchContent(before, 'WICHTIG behalten\n\ndanach', 'X')).toThrow(
			PatchAnchorUnsafeError
		);
		expect(plain(before)).toContain('erste Zeile');
	});

	it('HOCH-2: refuses to splice across a block that has no text (formula)', () => {
		const before = doc(
			para(text('Die Energie:')),
			{ type: 'blockMath', attrs: { latex: 'E = mc^2' } },
			para(text('Damit folgt der Rest.'))
		);
		// The projection hides the formula, so this anchor looks contiguous.
		expect(() => patchContent(before, 'Die Energie:\n\nDamit folgt der Rest.', 'X')).toThrow(
			PatchAnchorUnsafeError
		);
	});

	it('HOCH-2: same protection for diagrams, images and dividers', () => {
		for (const between of [
			{ type: 'mermaidBlock', attrs: { source: 'flowchart LR\n A-->B' } },
			{ type: 'image', attrs: { src: '/uploads/a.png' } },
			{ type: 'horizontalRule' },
		]) {
			const before = doc(para(text('A')), between, para(text('B')));
			expect(() => patchContent(before, 'A\n\nB', 'X')).toThrow(PatchAnchorUnsafeError);
		}
	});

	it('still allows a genuine cross-block replace of fully covered top-level blocks', () => {
		const before = doc(para(text('eins')), para(text('zwei')), para(text('drei')));
		const after = patchContent(before, 'eins\n\nzwei', 'neu');
		expect(plain(after)).toBe('neudrei');
	});

	it('MITTEL-5: hard breaks are part of the anchor text and can be replaced', () => {
		const before = doc(para(text('Zeile eins'), { type: 'hardBreak' }, text('Zeile zwei')));
		const after = patchContent(before, 'Zeile eins\nZeile zwei', 'Eine Zeile');
		expect(plain(after)).toBe('Eine Zeile');
		expect((after.content as any[])[0].content).toEqual([{ type: 'text', text: 'Eine Zeile' }]);
	});

	it('MITTEL-5: no phantom match across a hard break', () => {
		const before = doc(para(text('Zeile eins'), { type: 'hardBreak' }, text('Zeile zwei')));
		expect(() => patchContent(before, 'einsZeile', 'X')).toThrow(PatchAnchorNotFoundError);
	});

	it('MITTEL-3: emptying the document leaves a valid empty paragraph, not an empty doc', () => {
		const before = doc(para(text('eins')), para(text('zwei')));
		const after = patchContent(before, 'eins\n\nzwei', '');
		expect(after.content).toEqual([{ type: 'paragraph' }]);
	});

	it('NIEDRIG-8: overlapping occurrences count as ambiguous', () => {
		const before = doc(para(text('aaa')));
		expect(() => patchContent(before, 'aa', 'b')).toThrow(PatchAnchorAmbiguousError);
	});

	it('NIEDRIG-9: refuses an anchor that splits a surrogate pair', () => {
		const before = doc(para(text('x\u{1F468}y')));
		expect(() => patchContent(before, '\ud83d', 'Z')).toThrow(PatchAnchorUnsafeError);
		// The whole emoji is fine.
		expect(plain(patchContent(before, '\u{1F468}', 'Z'))).toBe('xZy');
	});

	it('NIEDRIG-7: whitespace-only replacement deletes the span', () => {
		const before = doc(para(text('eins')), para(text('zwei')), para(text('drei')));
		const after = patchContent(before, 'eins\n\nzwei', '   ');
		expect(plain(after)).toBe('drei');
	});
});
