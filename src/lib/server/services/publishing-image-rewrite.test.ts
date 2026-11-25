import { describe, expect, it } from 'vitest';
import { tiptapJsonToMarkdown } from '#lib/utils/markdown.ts';
import { basename } from 'node:path';

/**
 * Documents the exact image-URL-rewriting strategy each publishing transport
 * MUST use. If these tests break, broken images will land in external CMS /
 * static-site repos. Keep them green.
 */

const ATTACHMENT_PREFIX = '/uploads/attachments/';

const docWithLocalImage = {
	type: 'doc',
	content: [
		{
			type: 'paragraph',
			content: [
				{
					type: 'image',
					attrs: { src: '/uploads/attachments/team-id/abc.png', alt: 'cat' },
				},
			],
		},
	],
};

describe('Publishing image rewriting — Webhook + Pull-API strategy', () => {
	it('rewrites local /uploads paths to absolute URLs via baseUrl', () => {
		const md = tiptapJsonToMarkdown(docWithLocalImage, {
			baseUrl: 'https://app.orimora.com',
		});
		expect(md).toContain('https://app.orimora.com/uploads/attachments/team-id/abc.png');
		expect(md).not.toMatch(/\(\/uploads\//); // no bare relative paths
	});

	it('leaves external image URLs untouched', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'image',
							attrs: { src: 'https://cdn.example.com/img.png', alt: 'ext' },
						},
					],
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, { baseUrl: 'https://app.orimora.com' });
		expect(md).toContain('https://cdn.example.com/img.png');
		expect(md).not.toContain('app.orimora.com');
	});
});

describe('Publishing image rewriting — Git-Mirror strategy', () => {
	it('rewrites local images to ./assets/{basename} for in-repo bundling', () => {
		const md = tiptapJsonToMarkdown(docWithLocalImage, {
			resolveSrc: (src) =>
				src.startsWith(ATTACHMENT_PREFIX) ? `./assets/${basename(src)}` : src,
		});
		expect(md).toContain('./assets/abc.png');
		expect(md).not.toContain('/uploads/');
	});

	it('leaves external URLs alone in git-mirror mode', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'image',
							attrs: { src: 'https://cdn.example.com/x.png', alt: '' },
						},
					],
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, {
			resolveSrc: (src) =>
				src.startsWith(ATTACHMENT_PREFIX) ? `./assets/${basename(src)}` : src,
		});
		expect(md).toContain('https://cdn.example.com/x.png');
	});
});
