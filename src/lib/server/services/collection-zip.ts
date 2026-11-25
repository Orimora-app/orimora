import { and, asc, eq, isNull } from 'drizzle-orm';
import { documents, collections } from '#lib/server/db/schema/index.ts';
import {
	tiptapJsonToMarkdown,
	markdownToHtmlFragment,
	markdownToTiptapJson,
} from '#lib/utils/markdown.ts';
import JSZip from 'jszip';
import { logger } from '#lib/server/logger.ts';
import {
	assertResourceAccess,
	filterReadableResources,
	publishedOnlyConditions,
	type ServiceActor,
} from './access-control';
import { collectLocalImageSrcs, packImagesIntoZip, relativeImagePath } from './attachment-export';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
/**
 * Returns a filesystem-safe filename segment from a document title.
 * Preserves Unicode letters (ä, ö, ü, …) — only strips chars that are
 * illegal on Windows/macOS/Linux: / \ : * ? " < > |
 * Collision avoidance is handled by the caller with a counter suffix.
 */
function safeFilename(title: string): string {
	return (
		title
			.trim()
			.replace(/[/\\:*?"<>|]/g, '-')
			.replace(/\s+/g, ' ')
			.replace(/^[\s.-]+|[\s.-]+$/g, '')
			.slice(0, 100) || 'document'
	);
}

/** Legacy wrapper kept for HTML export; the id-suffix disambiguates HTML filenames. */
function safeExportBasename(title: string, id: string): string {
	const base = safeFilename(title).replace(/\s+/g, '-').slice(0, 72) || 'document';
	const short = id.replace(/-/g, '').slice(0, 8);
	return base + '-' + short;
}

/**
 * Builds a ZIP of all active documents in a collection (F-04-008).
 *
 * Pre-fix this function took a raw `teamId` and trusted the route layer
 * to authorise the caller — but the only Cookie-Session check was
 * `requireUser` (no per-collection ACL). Any team-member with a Cookie
 * session could download Restricted Collections via `/api/collections.export`
 * or `/api/v1/collections.export` even without read access.
 *
 * Post-fix: the function takes a `ServiceActor` and calls
 * `assertResourceAccess('read')` as the authoritative permission gate.
 * `AccessDeniedError` propagates to the route layer (`mapAccessDeniedError`
 * → 404/403). System actors (cron / backup workers) bypass the check via
 * `actor.isSystemAdmin = true` (`makeSystemActor`).
 *
 * Per-document permission overrides (`document_permissions`) are NOT
 * filtered — same trade-off as `buildTeamExportZip` (F-03-027b): the
 * N+1 cost would be linear in collection size and per-doc overrides are
 * an edge case. Documented as a follow-up finding if a user reports it.
 *
 * `opts.publishedOnly` (M-1) restricts the export to *published* documents.
 * Folder-share tokens (`kb_` with `publishedOnly`) must never see drafts —
 * every other v1 read surface enforces this, the ZIP export must too, or a
 * read-only share link leaks unpublished content. Off by default so cookie /
 * system-backup callers still export the full collection.
 *
 * Layout (Obsidian/Notion-style):
 *   - Leaf docs        → Title.md
 *   - Docs with kids   → Parent/Parent.md  +  Parent/Child.md
 *   - Grandchildren    → Parent/Child/Child.md  +  Parent/Child/Grandchild.md
 *   - Bundled images   → images/<basename>  (referenced via relative path)
 *
 * Pre-fix the parent doc landed as `Parent.md` next to a same-named folder
 * `Parent/Child.md`, which most file browsers display ambiguously and some
 * ZIP unpackers silently treat as a collision — the parent's content was
 * effectively invisible to the user. Putting the parent inside its own
 * folder makes the structure self-documenting and matches every export
 * format users coming from Notion or Obsidian expect.
 *
 * Images that live in `/uploads/attachments/<team>/<file>` are bundled
 * once at the zip root in `images/` and referenced from each `.md` via a
 * relative path computed by `relativeImagePath` — this fixes the original
 * bug where multi-doc exports silently dropped all attachments.
 */
export async function buildCollectionMarkdownZip(
	db: Db,
	actor: ServiceActor,
	collectionId: string,
	opts: { publishedOnly?: boolean } = {}
): Promise<{ filename: string; body: Uint8Array }> {
	await assertResourceAccess(db, actor, { kind: 'collection', id: collectionId }, 'read');

	const rows = await db
		.select()
		.from(documents)
		.where(
			and(
				eq(documents.teamId, actor.teamId),
				eq(documents.collectionId, collectionId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				...publishedOnlyConditions(opts.publishedOnly ?? false)
			)
		)
		.orderBy(asc(documents.sortOrder), asc(documents.createdAt));

	const docById = new Map(rows.map((d) => [d.id, d]));

	// Pre-compute which docs have at least one child — these need to be
	// nested inside their own folder so their `.md` lives alongside the
	// children instead of being a sibling of the same-named folder.
	const hasChildren = new Set<string>();
	for (const d of rows) {
		if (d.parentDocumentId) hasChildren.add(d.parentDocumentId);
	}

	/**
	 * Folder segments leading up to and INCLUDING `doc` when it has children.
	 * For a leaf doc the deepest segment is just the parent chain; for a
	 * branch doc we append the doc's own title so its `.md` ends up at
	 * `Parent/Child/Child.md`.
	 */
	function folderSegmentsFor(doc: (typeof rows)[number]): string[] {
		const segments: string[] = [];
		let current = doc.parentDocumentId ? docById.get(doc.parentDocumentId) : undefined;
		let depth = 0;
		while (current && depth < 8) {
			segments.unshift(safeFilename(current.title ?? 'Untitled'));
			current = current.parentDocumentId ? docById.get(current.parentDocumentId) : undefined;
			depth++;
		}
		if (hasChildren.has(doc.id)) {
			segments.push(safeFilename(doc.title ?? 'Untitled'));
		}
		return segments;
	}

	const zip = new JSZip();

	// Bundle every referenced image once, deduplicated across the whole
	// collection. The serializer rewrites `<img src>` to point at the
	// resulting `images/<basename>` path via `resolveSrc`.
	const allSrcs = new Set<string>();
	for (const doc of rows) {
		for (const src of collectLocalImageSrcs(doc.content)) allSrcs.add(src);
	}
	const srcToZipPath = await packImagesIntoZip(zip, allSrcs, 'images/');

	const usedPaths = new Set<string>();

	for (const doc of rows) {
		const title = doc.title ?? 'Untitled';
		const segments = folderSegmentsFor(doc);
		const base = safeFilename(title);
		const folder = segments.length ? segments.join('/') + '/' : '';

		let zipPath = `${folder}${base}.md`;
		let n = 2;
		while (usedPaths.has(zipPath)) {
			zipPath = `${folder}${base} ${n}.md`;
			n++;
		}
		usedPaths.add(zipPath);

		const markdown = doc.content
			? tiptapJsonToMarkdown(doc.content as object, {
					resolveSrc: (src) => {
						const target = srcToZipPath.get(src);
						return target ? relativeImagePath(zipPath, target) : src;
					},
				})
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
		zip.file(zipPath, `${frontmatter}\n\n# ${title}\n\n${markdown}`);
	}

	const body = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
	const collSlug = collectionId.slice(0, 8);
	return { filename: `collection-${collSlug}.zip`, body };
}

/**
 * Builds a ZIP of all active documents in a collection as standalone HTML files.
 * Each file is a self-contained HTML page with minimal inline CSS. (V.06)
 *
 * See `buildCollectionMarkdownZip` JSDoc for the actor / permission
 * model and the `opts.publishedOnly` flag (M-1) — this is the same gate,
 * applied symmetrically to the HTML variant so neither format leaks
 * Restricted-Collection contents nor drafts to a published-only token.
 */
export async function buildCollectionHtmlZip(
	db: Db,
	actor: ServiceActor,
	collectionId: string,
	opts: { publishedOnly?: boolean } = {}
): Promise<{ filename: string; body: Uint8Array }> {
	await assertResourceAccess(db, actor, { kind: 'collection', id: collectionId }, 'read');

	const rows = await db
		.select()
		.from(documents)
		.where(
			and(
				eq(documents.teamId, actor.teamId),
				eq(documents.collectionId, collectionId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				...publishedOnlyConditions(opts.publishedOnly ?? false)
			)
		)
		.orderBy(asc(documents.sortOrder), asc(documents.createdAt));

	const zip = new JSZip();
	const usedNames = new Set<string>();

	const baseCss = `
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:800px;margin:40px auto;padding:0 24px;color:#111;line-height:1.6}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin-top:1.5em}
pre{background:#f5f5f5;padding:16px;border-radius:6px;overflow-x:auto}
code{background:#f0f0f0;padding:2px 5px;border-radius:3px;font-size:.9em}
blockquote{margin:0;padding:0 1em;border-left:3px solid #ccc;color:#555}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #ddd;padding:8px 12px;text-align:left}
th{background:#f9f9f9;font-weight:600}
img{max-width:100%}
a{color:#2563eb}
.meta{font-size:.85em;color:#666;margin-bottom:2em;padding-bottom:1em;border-bottom:1px solid #eee}
`.trim();

	for (const doc of rows) {
		const title = doc.title ?? 'Untitled';
		let base = safeExportBasename(title, doc.id);
		let filename = `${base}.html`;
		let n = 2;
		while (usedNames.has(filename)) {
			filename = `${base}-${n}.html`;
			n++;
		}
		usedNames.add(filename);

		const markdown = doc.content ? tiptapJsonToMarkdown(doc.content as object) : '';
		const bodyHtml = markdownToHtmlFragment(markdown);
		const meta = [
			doc.publishedAt ? `Published: ${doc.publishedAt.toISOString().slice(0, 10)}` : null,
			`Updated: ${doc.updatedAt.toISOString().slice(0, 10)}`,
			`ID: ${doc.id}`,
		]
			.filter(Boolean)
			.join(' · ');

		const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${baseCss}</style>
</head>
<body>
<h1>${escapeHtml(doc.emoji ? `${doc.emoji} ${title}` : title)}</h1>
<p class="meta">${escapeHtml(meta)}</p>
${bodyHtml}
</body>
</html>`;

		zip.file(filename, html);
	}

	const body = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
	const collSlug = collectionId.slice(0, 8);
	return { filename: `collection-${collSlug}-html.zip`, body };
}

function escapeHtml(str: string): string {
	return str
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * Builds a single ZIP containing all active documents from all collections of a team.
 * Documents are grouped into sub-folders per collection.
 *
 * F-03-027b — per-collection ACL filter.
 *
 * Pre-fix this loaded ALL team documents regardless of `actor` ACL, so even
 * a `settings.backup`-cap-holder (Admin-group member, NOT a system admin)
 * could exfiltrate Restricted-Collection contents that they otherwise had no
 * read on. Now the function takes a `ServiceActor`, evaluates each collection
 * via `assertResourceAccess(...,'read')`, and silently SKIPS collections that
 * the actor cannot read. The caller receives `excludedCount` so the Response
 * layer can set `X-Export-Excluded-Count` for operator visibility.
 *
 * System admins (`actor.isSystemAdmin === true`) bypass the per-collection
 * check inside `assertResourceAccess` itself — they always export everything,
 * matching the "operator-level disaster recovery" use case for `makeSystemActor`.
 *
 * Documents without a collection (orphans) are NOT included in the team
 * export — this matches the pre-fix behaviour (the iteration was always
 * collection-keyed). They live in the in-memory grouping map only as a
 * side-effect of the bulk SELECT.
 *
 * Per-document permission overrides on collection-bound docs are NOT
 * re-evaluated here — a per-doc `assertResourceAccess` would be N+1 against
 * the document count, and the overwhelming majority of docs inherit their
 * collection ACL. If a doc is restricted *more* than its collection (rare),
 * it gets included via this path; that is documented as an accepted edge
 * case in the F-03-027b triage note.
 */
export interface TeamExportResult {
	filename: string;
	body: Uint8Array;
	/** How many collections + orphan-docs were silently skipped due to ACL. */
	excludedCount: number;
}

export async function buildTeamExportZip(
	db: Db,
	actor: ServiceActor,
	format: 'md' | 'html' = 'md'
): Promise<TeamExportResult> {
	const teamId = actor.teamId;

	// Fetch all collections and documents in two queries instead of N+1.
	const [allCols, allDocs] = await Promise.all([
		db
			.select({ id: collections.id, name: collections.name })
			.from(collections)
			.where(
				and(
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt),
					isNull(collections.archivedAt)
				)
			)
			.orderBy(asc(collections.name)),
		db
			.select()
			.from(documents)
			.where(
				and(
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt),
					isNull(documents.archivedAt)
				)
			)
			.orderBy(asc(documents.sortOrder), asc(documents.createdAt)),
	]);

	// Bulk-filter collections by per-actor read permission (closes F-02-011).
	// Pre-fix this loop ran one `assertResourceAccess` per collection
	// (sequential because parallel reads would hammer the permission tables).
	// `filterReadableResources` collapses N×{owner-lookup + groupIds + ACL}
	// into one owner bulk-SELECT plus one ACL bulk-SELECT, regardless of
	// collection count. Order is preserved so the resulting ZIP layout is
	// deterministic across runs.
	const allowedIds = await filterReadableResources(
		db,
		actor,
		'collection',
		allCols.map((c) => c.id)
	);
	const allowedSet = new Set(allowedIds);
	const cols = allCols.filter((c) => allowedSet.has(c.id));
	let excludedCount = allCols.length - cols.length;

	// Group documents by collectionId in memory — avoids a DB round-trip per collection.
	const docsByCollection = new Map<string, (typeof allDocs)[number][]>();
	for (const doc of allDocs) {
		const colId = doc.collectionId ?? '__no_collection__';
		let bucket = docsByCollection.get(colId);
		if (!bucket) {
			bucket = [];
			docsByCollection.set(colId, bucket);
		}
		bucket.push(doc);
	}

	const zip = new JSZip();

	// Bundle attachments once at the zip root and let every doc reference
	// the dedup'd copy via a relative path (`../images/foo.png` for docs
	// nested one folder deep under their collection). Only the Markdown
	// format gets attachment-rewriting — the HTML export keeps the existing
	// absolute-path behaviour to avoid changing its output contract here.
	let srcToZipPath = new Map<string, string>();
	if (format === 'md') {
		const allSrcs = new Set<string>();
		for (const docList of docsByCollection.values()) {
			for (const doc of docList) {
				for (const src of collectLocalImageSrcs(doc.content)) allSrcs.add(src);
			}
		}
		srcToZipPath = await packImagesIntoZip(zip, allSrcs, 'images/');
	}

	for (const col of cols) {
		const folderName =
			col.name
				.replace(/[^a-z0-9._-]+/gi, '-')
				.replace(/^-+|-+$/g, '')
				.slice(0, 60) || col.id.slice(0, 8);

		const rows = docsByCollection.get(col.id) ?? [];
		const usedNames = new Set<string>();

		for (const doc of rows) {
			const title = doc.title ?? 'Untitled';
			let base = safeExportBasename(title, doc.id);
			const ext = format === 'html' ? '.html' : '.md';
			let filename = `${folderName}/${base}${ext}`;
			let n = 2;
			while (usedNames.has(filename)) {
				filename = `${folderName}/${base}-${n}${ext}`;
				n++;
			}
			usedNames.add(filename);

			if (format === 'html') {
				const markdown = doc.content ? tiptapJsonToMarkdown(doc.content as object) : '';
				const bodyHtml = markdownToHtmlFragment(markdown);
				const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${bodyHtml}</body></html>`;
				zip.file(filename, html);
			} else {
				const markdown = doc.content
					? tiptapJsonToMarkdown(doc.content as object, {
							resolveSrc: (src) => {
								const target = srcToZipPath.get(src);
								return target ? relativeImagePath(filename, target) : src;
							},
						})
					: '';
				const frontmatter = `---\ntitle: "${title.replace(/"/g, '\\"')}"\nid: ${doc.id}\ncollection: "${col.name.replace(/"/g, '\\"')}"\nupdated: ${doc.updatedAt.toISOString()}\n---\n\n`;
				zip.file(filename, `${frontmatter}# ${title}\n\n${markdown}`);
			}
		}
	}

	const body = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
	const suffix = format === 'html' ? '-html' : '';
	return { filename: `team-export${suffix}.zip`, body, excludedCount };
}

/** Strips YAML frontmatter block from the top of a Markdown string. */
function stripFrontmatter(md: string): { body: string; title?: string } {
	const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
	if (!match) return { body: md };

	const frontmatter = match[1] ?? '';
	let body = (match[2] ?? '').trimStart();
	// Remove first H1 if it matches title (avoids duplication)
	const titleMatch = frontmatter.match(/^title:\s*"?(.+?)"?\s*$/m);
	const title = titleMatch?.[1];
	if (title) {
		body = body.replace(/^#\s+.+\n?/, '').trimStart();
	}
	return { body, title };
}

export interface ImportResult {
	imported: number;
	skipped: number;
	errors: string[];
}

/**
 * Imports documents from a Markdown ZIP into the given collection (or creates one).
 * Each `.md` file in the ZIP becomes a document.
 * Frontmatter `title:` is used as the document title; filename is the fallback.
 */
export async function importCollectionFromZip(
	db: Db,
	teamId: string,
	userId: string,
	collectionId: string,
	zipBuffer: Buffer
): Promise<ImportResult> {
	// Validate collection ownership (SDL-18: reject trashed collections as import targets)
	const [col] = await db
		.select({ id: collections.id })
		.from(collections)
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);

	if (!col) throw new Error('Collection not found');

	const zip = new JSZip();
	await zip.loadAsync(zipBuffer);

	const result: ImportResult = { imported: 0, skipped: 0, errors: [] };

	const mdFiles = Object.entries(zip.files).filter(
		([name, file]) => !file.dir && name.toLowerCase().endsWith('.md')
	);

	if (mdFiles.length === 0) {
		throw new Error('No Markdown files found in the ZIP.');
	}

	// Get current max sortOrder
	const [maxRow] = await db
		.select({ max: documents.sortOrder })
		.from(documents)
		.where(and(eq(documents.teamId, teamId), eq(documents.collectionId, collectionId)))
		.orderBy(asc(documents.sortOrder))
		.limit(1);

	let sortOrder = (maxRow?.max ?? 0) + 1000;

	for (const [name, file] of mdFiles) {
		try {
			const raw = await file.async('string');
			const { body, title: frontmatterTitle } = stripFrontmatter(raw);

			// Use frontmatter title, or derive from filename
			const filename = name.split('/').pop() ?? name;
			const filenameTitle = filename.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim();
			const title = (frontmatterTitle ?? filenameTitle).slice(0, 255) || 'Untitled';

			const content = markdownToTiptapJson(body) as Record<string, unknown>;
			// Extract plain text
			const text = body
				.replace(/[#*`_~[\]>]/g, ' ')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 5000);

			await db.insert(documents).values({
				title,
				content,
				text,
				teamId,
				collectionId,
				createdById: userId,
				lastModifiedById: userId,
				sortOrder,
				revision: 1,
			});

			sortOrder += 100;
			result.imported++;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			logger.warn('Failed to import document from ZIP', { file: name, error: msg });
			result.errors.push(`${name}: ${msg}`);
			result.skipped++;
		}
	}

	return result;
}
