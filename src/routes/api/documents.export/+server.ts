import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseQuery } from '#lib/server/api-helpers.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { canReadDocument } from '#lib/server/services/access-control.ts';
import { tiptapJsonToMarkdown } from '#lib/utils/markdown.ts';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import JSZip from 'jszip';
import {
	collectLocalImageSrcs,
	packImagesIntoZip,
	relativeImagePath,
} from '#lib/server/services/attachment-export.ts';

const querySchema = z.object({
	id: z.string().uuid(),
	format: z.enum(['markdown', 'json', 'zip']).default('markdown'),
});

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const { id, format } = parseQuery(event, querySchema);

	const doc = await findDocument(event.locals.db, id, user.teamId);
	if (!doc) throw error(404, 'Document not found');

	// A3-H-10: gate restricted-collection reads on the export path too — an
	// excluded member must not pull full content/markdown/json/zip by id.
	const readable = await canReadDocument(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		doc
	);
	if (!readable) throw error(404, 'Document not found');

	const title = doc.title ?? 'Untitled';

	if (format === 'json') {
		const payload = {
			id: doc.id,
			title: doc.title,
			emoji: doc.emoji,
			collectionId: doc.collectionId,
			content: doc.content,
			text: doc.text,
			publishedAt: doc.publishedAt?.toISOString() ?? null,
			createdAt: doc.createdAt.toISOString(),
			updatedAt: doc.updatedAt.toISOString(),
			revision: doc.revision,
		};
		const filename = `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'document'}.json`;
		return new Response(JSON.stringify(payload, null, 2), {
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				'Content-Disposition': `attachment; filename="${filename}"`,
			},
		});
	}

	if (format === 'zip') {
		const slug = title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'document';
		const mdZipPath = `${slug}.md`;
		const zip = new JSZip();

		// Bundle attachments via the shared helper so the path-traversal
		// guard, deduplication, and basename-collision handling stay in one
		// place (used identically by collection + team exports).
		const srcs = collectLocalImageSrcs(doc.content);
		const srcToZipPath = await packImagesIntoZip(zip, srcs, 'images/');

		const zipMarkdown = doc.content
			? tiptapJsonToMarkdown(doc.content as object, {
					resolveSrc: (src) => {
						const target = srcToZipPath.get(src);
						return target ? relativeImagePath(mdZipPath, target) : src;
					},
				})
			: '';

		const zipFrontmatter = [
			'---',
			`title: "${title.replace(/"/g, '\\"')}"`,
			`id: ${doc.id}`,
			`created: ${doc.createdAt.toISOString()}`,
			`updated: ${doc.updatedAt.toISOString()}`,
			doc.publishedAt ? `published: ${doc.publishedAt.toISOString()}` : null,
			'---',
		]
			.filter(Boolean)
			.join('\n');

		zip.file(mdZipPath, `${zipFrontmatter}\n\n# ${title}\n\n${zipMarkdown}`);

		const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

		return new Response(new Uint8Array(zipBuffer), {
			headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${slug}.zip"`,
			},
		});
	}

	const markdown = doc.content
		? tiptapJsonToMarkdown(doc.content as object, { baseUrl: event.url.origin })
		: '';

	const frontmatter = [
		'---',
		`title: "${title.replace(/"/g, '\\"')}"`,
		`id: ${doc.id}`,
		`created: ${doc.createdAt.toISOString()}`,
		`updated: ${doc.updatedAt.toISOString()}`,
		doc.publishedAt ? `published: ${doc.publishedAt.toISOString()}` : null,
		'---',
	]
		.filter(Boolean)
		.join('\n');

	const body = `${frontmatter}\n\n# ${title}\n\n${markdown}`;
	const filename = `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`;

	return new Response(body, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8',
			'Content-Disposition': `attachment; filename="${filename}"`,
		},
	});
};
