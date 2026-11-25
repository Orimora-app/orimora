import JSZip from 'jszip';
import { markdownToTiptapJson, tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
import { createDocument } from './documents';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
const MAX_ZIP_BYTES = 18 * 1024 * 1024;
const MAX_FILES = 120;

export interface ImportZipResult {
	created: number;
	errors: string[];
}

function parseMarkdownEntry(raw: string, fallbackTitle: string): { title: string; body: string } {
	let title = fallbackTitle.replace(/\.md$/i, '').trim() || 'Imported';
	let body = raw;
	if (raw.startsWith('---')) {
		const end = raw.indexOf('\n---', 3);
		if (end !== -1) {
			const fm = raw.slice(3, end);
			const m = fm.match(/^title:\s*["']?(.+?)["']?\s*$/im);
			if (m?.[1]) title = m[1].trim();
			body = raw.slice(end + 4).replace(/^\s+/, '');
		}
	}
	return { title, body };
}

/**
 * Creates one draft document per `.md` file in the ZIP (root or one subdirectory level).
 */
export async function importMarkdownZipToCollection(
	db: Db,
	teamId: string,
	collectionId: string,
	createdById: string,
	buffer: ArrayBuffer
): Promise<ImportZipResult> {
	if (buffer.byteLength > MAX_ZIP_BYTES) {
		throw new Error('ZIP_TOO_LARGE');
	}

	const zip = await JSZip.loadAsync(buffer);
	const errors: string[] = [];
	let created = 0;
	let mdCount = 0;

	for (const [path, entry] of Object.entries(zip.files)) {
		if (entry.dir) continue;
		const lower = path.toLowerCase();
		if (!lower.endsWith('.md')) continue;
		if (path.includes('..') || path.startsWith('/')) {
			errors.push(`skipped unsafe path: ${path}`);
			continue;
		}
		const depth = path.split('/').filter(Boolean).length;
		if (depth > 2) {
			errors.push(`skipped nested path: ${path}`);
			continue;
		}

		mdCount++;
		if (mdCount > MAX_FILES) {
			errors.push('Stopped: more than 120 markdown files');
			break;
		}

		try {
			const raw = await entry.async('text');
			const name = path.split('/').pop() ?? 'doc.md';
			const { title, body } = parseMarkdownEntry(raw, name);
			const content = markdownToTiptapJson(body) as Record<string, unknown>;
			const text = tiptapJsonToPlainText(content);
			await createDocument(db, {
				teamId,
				createdById,
				collectionId,
				title,
				content,
				text,
			});
			created++;
		} catch (e) {
			errors.push(`${path}: ${e instanceof Error ? e.message : 'failed'}`);
		}
	}

	return { created, errors };
}
