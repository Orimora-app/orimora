import { describe, expect, it } from 'vitest';
import { exportFrontmatter } from './export-frontmatter';

const base = {
	title: 'Runbook',
	id: '11111111-1111-4111-8111-111111111111',
	createdAt: new Date('2026-01-01T00:00:00Z'),
	updatedAt: new Date('2026-02-01T00:00:00Z'),
	publishedAt: null,
	verifiedAt: new Date('2026-03-01T00:00:00Z'),
};

describe('exportFrontmatter', () => {
	it('should write the fields in a fixed order and leave out what is not set', () => {
		expect(exportFrontmatter(base)).toBe(
			[
				'---',
				'title: "Runbook"',
				'id: 11111111-1111-4111-8111-111111111111',
				'created: 2026-01-01T00:00:00.000Z',
				'updated: 2026-02-01T00:00:00.000Z',
				'verified: 2026-03-01T00:00:00.000Z',
				'---',
			].join('\n')
		);
	});

	it('should add the collection and the publication date when they exist', () => {
		const text = exportFrontmatter({
			...base,
			collection: 'Ops',
			publishedAt: new Date('2026-02-15T00:00:00Z'),
		});

		expect(text.split('\n')).toEqual([
			'---',
			'title: "Runbook"',
			'id: 11111111-1111-4111-8111-111111111111',
			'collection: "Ops"',
			'created: 2026-01-01T00:00:00.000Z',
			'updated: 2026-02-01T00:00:00.000Z',
			'published: 2026-02-15T00:00:00.000Z',
			'verified: 2026-03-01T00:00:00.000Z',
			'---',
		]);
	});

	it('should escape quotes in the title and the collection name', () => {
		const text = exportFrontmatter({ ...base, title: 'The "real" one', collection: 'A "B"' });

		expect(text).toContain('title: "The \\"real\\" one"');
		expect(text).toContain('collection: "A \\"B\\""');
	});
});
