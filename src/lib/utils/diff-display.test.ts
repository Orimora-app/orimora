import { describe, it, expect } from 'vitest';
import { formatDiffSegmentForDisplay } from './diff-display';

describe('formatDiffSegmentForDisplay', () => {
	it('escapes angle brackets', () => {
		expect(formatDiffSegmentForDisplay('<script>')).not.toContain('<script>');
		expect(formatDiffSegmentForDisplay('<script>')).toContain('&lt;');
	});

	it('renders bold markers', () => {
		const html = formatDiffSegmentForDisplay('**Hi**');
		expect(html).toContain('<strong>Hi</strong>');
	});

	it('allows only https links', () => {
		const html = formatDiffSegmentForDisplay('[x](https://a.example/b)');
		expect(html).toContain('href="https://a.example/b"');
		expect(formatDiffSegmentForDisplay('[x](javascript:alert(1))')).not.toContain('href=');
	});
});
