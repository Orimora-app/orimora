import { describe, it, expect } from 'vitest';
import {
	isDiffActive,
	parseRevisionDiffResponse,
	type RevisionDiffApiResponse,
} from './revision-diff';

describe('revision-diff — isDiffActive', () => {
	const base = { highlightChanges: true, selectedRevisionId: 'a', headRevisionId: 'b' };

	it('is active when highlighting on and two distinct revisions chosen', () => {
		expect(isDiffActive(base)).toBe(true);
	});

	it('is inactive when highlighting is off', () => {
		expect(isDiffActive({ ...base, highlightChanges: false })).toBe(false);
	});

	it('is inactive when a revision is missing', () => {
		expect(isDiffActive({ ...base, selectedRevisionId: null })).toBe(false);
		expect(isDiffActive({ ...base, headRevisionId: null })).toBe(false);
	});

	it('is inactive when both revisions are the same', () => {
		expect(isDiffActive({ ...base, headRevisionId: 'a' })).toBe(false);
	});
});

describe('revision-diff — parseRevisionDiffResponse', () => {
	const from = { revision: 3, authorName: 'Ada', createdAt: '2026-01-01' };
	const to = { revision: 5, authorName: 'Bob', createdAt: '2026-02-02' };
	const okBody: RevisionDiffApiResponse = {
		ok: true,
		data: {
			parts: [{ kind: 'equal', text: 'x' }],
			from,
			to,
			fromMarkdown: '# a',
			toMarkdown: '# b',
		},
	};

	it('throws on a non-ok HTTP status with the status in the message', () => {
		expect(() => parseRevisionDiffResponse(false, 500, { ok: false })).toThrow('HTTP 500');
	});

	it('prefers the server error message when present', () => {
		expect(() => parseRevisionDiffResponse(true, 200, { ok: false, error: 'nope' })).toThrow(
			'nope'
		);
	});

	it('throws when parts is not an array', () => {
		expect(() =>
			parseRevisionDiffResponse(true, 200, { ok: true, data: { parts: 'no' } })
		).toThrow('Invalid diff response');
	});

	it('returns parts, fromTo and markdownPair when both endpoints are present', () => {
		const result = parseRevisionDiffResponse(true, 200, okBody);
		expect(result.parts).toEqual([{ kind: 'equal', text: 'x' }]);
		expect(result.fromTo).toEqual({
			from: 3,
			to: 5,
			fromMeta: { authorName: 'Ada', createdAt: '2026-01-01' },
			toMeta: { authorName: 'Bob', createdAt: '2026-02-02' },
		});
		expect(result.markdownPair).toEqual({ from: '# a', to: '# b' });
	});

	it('leaves fromTo/markdownPair null when an endpoint is missing', () => {
		const result = parseRevisionDiffResponse(true, 200, {
			ok: true,
			data: { parts: [], from },
		});
		expect(result.parts).toEqual([]);
		expect(result.fromTo).toBeNull();
		expect(result.markdownPair).toBeNull();
	});

	it('defaults missing markdown to empty strings', () => {
		const result = parseRevisionDiffResponse(true, 200, {
			ok: true,
			data: { parts: [], from, to },
		});
		expect(result.markdownPair).toEqual({ from: '', to: '' });
	});
});
