import { basename, dirname, join, relative } from 'path';
import { readFile } from 'fs/promises';
import type JSZip from 'jszip';
import { logger } from '#lib/server/logger.ts';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';

/**
 * Shared attachment-export helpers used by all three export pathways:
 *   - `documents.export?format=zip`        — single document
 *   - `buildCollectionMarkdownZip`         — one collection
 *   - `buildTeamExportZip`                 — entire team / backup cron
 *
 * Pre-DRY each pathway re-implemented its own "walk TipTap content, find
 * image srcs, copy files into the zip" loop — and only the single-doc route
 * actually did it. The collection + team exports omitted images entirely, so
 * any user exporting more than one document at a time silently lost their
 * attachments. Centralising the logic here closes both bugs at once and
 * makes the path-containment guard impossible to forget.
 */

/** Absolute root directory for uploaded attachments. */
export const UPLOADS_DIR = join(process.cwd(), 'uploads', 'attachments');

/** URL path prefix for server-local attachment files. */
export const ATTACHMENT_PREFIX = '/uploads/attachments/';

interface ProseMirrorNode {
	type: string;
	content?: ProseMirrorNode[];
	attrs?: Record<string, unknown>;
}

/**
 * Recursively collects all `/uploads/attachments/…` src values from image
 * nodes in a TipTap JSON document. Returns unique values only.
 *
 * Accepts `unknown` because callers store TipTap content as `jsonb` and
 * pull it back as `Record<string, unknown>` — narrowing happens inside.
 * Non-object inputs and missing `content`/`attrs` keys are tolerated.
 */
export function collectLocalImageSrcs(content: unknown): string[] {
	if (!content || typeof content !== 'object') return [];

	const srcs = new Set<string>();
	function walk(n: ProseMirrorNode) {
		if (n.type === 'image') {
			const src = n.attrs?.src as string | undefined;
			if (src?.startsWith(ATTACHMENT_PREFIX)) srcs.add(src);
		}
		for (const child of n.content ?? []) walk(child);
	}
	walk(content as ProseMirrorNode);
	return Array.from(srcs);
}

/**
 * Reads every referenced attachment from disk and stores it in the zip under
 * `${zipPrefix}/<basename>`. Returns a map `originalSrc → zipPath` that the
 * markdown serializer's `resolveSrc` callback uses to rewrite `![alt](…)`
 * references to point at the bundled copy.
 *
 * Files that miss on disk (manually deleted upload, broken DB reference) are
 * skipped with a warning so the rest of the export still succeeds. The
 * `safeResolveInside` guard rejects path-traversal attempts so a malicious
 * TipTap payload can't trick the export into bundling `/etc/passwd`.
 *
 * Filename-collisions (two different srcs sharing the same basename — possible
 * after a team rename or re-upload) are disambiguated with a `-2`, `-3`, …
 * suffix so we never silently overwrite one image with another.
 */
export async function packImagesIntoZip(
	zip: JSZip,
	srcs: Iterable<string>,
	zipPrefix: string
): Promise<Map<string, string>> {
	const srcToZipPath = new Map<string, string>();
	const usedNames = new Set<string>();

	for (const src of srcs) {
		if (!src.startsWith(ATTACHMENT_PREFIX)) continue;

		const relPath = src.slice(ATTACHMENT_PREFIX.length);
		const diskPath = safeResolveInside(UPLOADS_DIR, relPath);
		if (!diskPath) {
			logger.warn('Export: image src tries to escape uploads directory, skipping', { src });
			continue;
		}

		let bytes: Buffer;
		try {
			bytes = await readFile(diskPath);
		} catch (err) {
			logger.warn('Export: attachment file not found on disk, skipping', {
				src,
				diskPath,
				error: err instanceof Error ? err.message : String(err),
			});
			continue;
		}

		const original = basename(src);
		const dot = original.lastIndexOf('.');
		const stem = dot > 0 ? original.slice(0, dot) : original;
		const ext = dot > 0 ? original.slice(dot) : '';

		let filename = original;
		let n = 2;
		while (usedNames.has(filename)) {
			filename = `${stem}-${n}${ext}`;
			n++;
		}
		usedNames.add(filename);

		const zipPath = `${zipPrefix}${filename}`;
		zip.file(zipPath, bytes);
		srcToZipPath.set(src, zipPath);
	}

	return srcToZipPath;
}

/**
 * Builds a relative Markdown-link path from a `.md` file's zip location to a
 * bundled image's zip location. Needed because Markdown viewers resolve
 * `![alt](…)` relative to the file, not the archive root — so a doc nested
 * three folders deep needs `../../../images/foo.png`.
 *
 * Both inputs are POSIX-style zip paths (forward slashes). `path.relative`
 * may emit backslashes on Windows runners; we normalise to `/` so the
 * exported Markdown is portable across platforms.
 *
 * @example
 *   relativeImagePath('Eltern/Kind.md', 'images/foo.png') === '../images/foo.png'
 *   relativeImagePath('top.md',         'images/foo.png') === 'images/foo.png'
 */
export function relativeImagePath(mdZipPath: string, imageZipPath: string): string {
	const mdDir = dirname(mdZipPath);
	const rel = mdDir === '.' || mdDir === '' ? imageZipPath : relative(mdDir, imageZipPath);
	return rel.replace(/\\/g, '/');
}
