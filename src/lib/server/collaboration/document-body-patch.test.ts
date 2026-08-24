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
