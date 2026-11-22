#!/usr/bin/env node
/**
 * Read-only report: documents whose stored Yjs state and `documents.content`
 * disagree.
 *
 *   docker exec -i <container> node scripts/collab-divergence-report.mjs
 *   docker exec -i <container> node scripts/collab-divergence-report.mjs --json
 *
 * Why this exists: once a document has a row in `yjs_documents`, that state
 * wins over `documents.content` when the editor or the Body-Command Port loads
 * it. Until 2026-06-28 external writers (MCP, REST v1, the Obsidian plugin)
 * wrote the column only. A document that was opened in the editor and then
 * written externally before that date can still carry a newer column and an
 * older Yjs state. Readers (get_document, export, search, pull) show the
 * column; the editor and every patch/append act on the old state and then
 * overwrite the column with it.
 *
 * The script writes nothing. It prints ids, titles, timestamps and sizes, never
 * body text.
 *
 * Classification per document:
 *   - identical       same body
 *   - structure_only  same text and embedded nodes, different JSON shape (marks,
 *                     block attributes, text-node splitting): usually harmless
 *   - text_differs    the readable body differs: a real divergence
 *
 * Standalone (plain Node + `postgres`, `yjs`, `y-prosemirror` from the image's
 * node_modules), like run-migrations.mjs and login-link.mjs.
 */
import { pathToFileURL } from 'node:url';

/** @param {unknown} v */
function isObject(v) {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Drops null/undefined attributes and empty containers and sorts keys, so the
 * editor's JSON (explicit nulls) and the Yjs projection (omitted) compare equal.
 * @param {unknown} value
 * @returns {unknown}
 */
export function normalize(value) {
	if (Array.isArray(value)) return value.map(normalize);
	if (!isObject(value)) return value;
	/** @type {Record<string, unknown>} */
	const out = {};
	for (const key of Object.keys(value).sort()) {
		const v = normalize(/** @type {Record<string, unknown>} */ (value)[key]);
		if (v === null || v === undefined) continue;
		if (Array.isArray(v) && v.length === 0) continue;
		if (isObject(v) && Object.keys(v).length === 0) continue;
		out[key] = v;
	}
	return out;
}

/**
 * Readable fingerprint of a ProseMirror document: text, one line per textblock,
 * plus a signature for every leaf node that is not text (image, math, diagram),
 * so a change that lives only in attributes still counts.
 * @param {unknown} node
 * @returns {string}
 */
export function fingerprint(node) {
	/** @type {string[]} */
	const parts = [];
	/** @param {unknown} n */
	function walk(n) {
		if (!isObject(n)) return;
		const rec =
			/** @type {{type?: unknown, text?: unknown, content?: unknown, attrs?: unknown}} */ (n);
		if (typeof rec.text === 'string') {
			parts.push(rec.text);
			return;
		}
		if (Array.isArray(rec.content) && rec.content.length > 0) {
			const inline = rec.content.some((c) => isObject(c) && typeof c.text === 'string');
			for (const child of rec.content) walk(child);
			if (inline) parts.push('\n');
			return;
		}
		if (rec.type === 'doc' || rec.type === 'paragraph' || rec.type === 'heading') {
			parts.push('\n');
			return;
		}
		parts.push(`[${String(rec.type)}:${JSON.stringify(normalize(rec.attrs ?? {}))}]\n`);
	}
	walk(node);
	return parts.join('').replace(/\n+/g, '\n').trim();
}

/**
 * @param {unknown} columnContent  `documents.content`
 * @param {unknown} yjsContent     body decoded from `yjs_documents.state`
 * @returns {'identical'|'structure_only'|'text_differs'}
 */
export function classify(columnContent, yjsContent) {
	if (JSON.stringify(normalize(columnContent)) === JSON.stringify(normalize(yjsContent))) {
		return 'identical';
	}
	return fingerprint(columnContent) === fingerprint(yjsContent)
		? 'structure_only'
		: 'text_differs';
}

/**
 * @param {import('postgres').Sql} sql
 * @returns {Promise<{total: number, counts: Record<string, number>, undecodable: number, rows: Array<Record<string, unknown>>}>}
 */
export async function buildReport(sql) {
	const Y = await import('yjs');
	const { yDocToProsemirrorJSON } = await import('y-prosemirror');

	/** @type {Record<string, number>} */
	const counts = { identical: 0, structure_only: 0, text_differs: 0 };
	/** @type {Array<Record<string, unknown>>} */
	const rows = [];
	let total = 0;
	let undecodable = 0;

	const cursor = sql`
		SELECT d.id, d.title, d.content, d.updated_at AS column_updated_at,
		       y.state, y.updated_at AS yjs_updated_at
		FROM yjs_documents y
		JOIN documents d ON d.id = y.document_id
		WHERE d.deleted_at IS NULL
		ORDER BY d.updated_at DESC
	`.cursor(25);

	for await (const batch of cursor) {
		for (const row of batch) {
			total++;
			let yjsContent;
			try {
				const ydoc = new Y.Doc();
				Y.applyUpdate(ydoc, new Uint8Array(row.state));
				yjsContent = yDocToProsemirrorJSON(ydoc, 'prosemirror');
				ydoc.destroy();
			} catch {
				undecodable++;
				rows.push({ id: row.id, title: row.title, kind: 'undecodable' });
				continue;
			}
			const columnContent = row.content ?? { type: 'doc', content: [] };
			const kind = classify(columnContent, yjsContent);
			counts[kind] = (counts[kind] ?? 0) + 1;
			if (kind === 'identical') continue;
			const columnAt = new Date(row.column_updated_at);
			const yjsAt = new Date(row.yjs_updated_at);
			rows.push({
				id: row.id,
				title: row.title,
				kind,
				columnUpdatedAt: columnAt.toISOString(),
				yjsUpdatedAt: yjsAt.toISOString(),
				newer: columnAt > yjsAt ? 'column' : 'yjs',
				columnChars: fingerprint(columnContent).length,
				yjsChars: fingerprint(yjsContent).length,
			});
		}
	}
	return { total, counts, undecodable, rows };
}

async function main() {
	if (!process.env.DATABASE_URL) {
		console.error('DATABASE_URL is not set. Run this inside the app container.');
		process.exit(2);
	}
	const asJson = process.argv.includes('--json');
	const { default: postgres } = await import('postgres');
	const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
	try {
		// Belt and braces: the session cannot write even if a statement tried to.
		await sql`SET default_transaction_read_only = on`;
		const report = await buildReport(sql);
		if (asJson) {
			console.log(JSON.stringify(report, null, 2));
			return;
		}
		console.log(`Documents with a stored Yjs state: ${report.total}`);
		console.log(`  identical:       ${report.counts.identical}`);
		console.log(`  structure only:  ${report.counts.structure_only}`);
		console.log(`  text differs:    ${report.counts.text_differs}`);
		if (report.undecodable) console.log(`  undecodable:     ${report.undecodable}`);
		const real = report.rows.filter((r) => r.kind !== 'structure_only');
		if (real.length === 0) {
			console.log('\nNo document with a diverging body.');
			return;
		}
		console.log('\nDiverging documents (newest column write first):');
		for (const r of real) {
			if (r.kind === 'undecodable') {
				console.log(`- ${r.id}  UNDECODABLE  ${r.title}`);
				continue;
			}
			console.log(
				`- ${r.id}  newer=${r.newer}  column ${r.columnUpdatedAt} (${r.columnChars} chars)` +
					`  yjs ${r.yjsUpdatedAt} (${r.yjsChars} chars)  ${r.title}`
			);
		}
	} finally {
		await sql.end({ timeout: 5 });
	}
}

// Also runs when piped in (`node --input-type=module - < script`): no argv[1] then.
if (
	!process.argv[1] ||
	process.argv[1] === '-' ||
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : err);
		process.exit(1);
	});
}
