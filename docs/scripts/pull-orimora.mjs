// Dogfooding: pull the "Praxistipps" section of these very docs from Orimora at
// build time. This is the live example of the recipe in guides/static-sites-pull
// — Orimora is the source, the docs site is the adapter.
//
// Transport: a FOLDER SHARE. Orimora's owner creates a read-only, published-only
// share for the Praxistipps collection (Sidebar → collection → "Mit Dienst
// verbinden…"), which mints a scoped token. We pull that collection's published
// documents as Markdown via the public Pull-API.
//
// ROBUST BY DESIGN: if the env vars are missing, or Orimora is unreachable, this
// script SKIPS (exit 0) so the docs build never fails because of an Orimora
// outage or an unconfigured environment. The committed index page stays either way.
import { mkdir, writeFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const BASE = process.env.ORIMORA_URL; //                      e.g. https://wiki.example.com
const COLLECTION = process.env.ORIMORA_PRAXISTIPPS_COLLECTION; // collection id (folder share)
const TOKEN = process.env.ORIMORA_PRAXISTIPPS_TOKEN; //         folder-share token (kb_…)
const OUT = 'src/content/docs/praxistipps';
const PAGE = 200;

if (!BASE || !COLLECTION || !TOKEN) {
	console.log(
		'[pull-orimora] ORIMORA_URL / ORIMORA_PRAXISTIPPS_COLLECTION / ORIMORA_PRAXISTIPPS_TOKEN ' +
			'not set — skipping Praxistipps pull (build continues with the existing index).'
	);
	process.exit(0);
}

async function pull() {
	const docs = [];
	let offset = 0;
	let total = Infinity;
	do {
		const url = new URL(`${BASE}/api/v1/documents`);
		url.searchParams.set('collectionId', COLLECTION);
		url.searchParams.set('format', 'markdown');
		url.searchParams.set('limit', String(PAGE));
		url.searchParams.set('offset', String(offset));
		const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
		if (!res.ok) throw new Error(`Pull failed: ${res.status} ${res.statusText}`);
		const { data, total: t } = await res.json();
		docs.push(...data);
		total = typeof t === 'number' ? t : docs.length;
		offset += PAGE;
	} while (docs.length < total && offset < total);
	return docs;
}

function toMarkdownFile(doc) {
	// `markdownText` is the serialized body (folder-pull, ?format=markdown). Only the
	// title travels as frontmatter — Starlight's docsSchema requires it; no curated
	// frontmatter mapping exists in the folder-pull model.
	const fm = { title: doc.title };
	const yaml = Object.entries(fm)
		.filter(([, v]) => v !== null && v !== undefined)
		.map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
		.join('\n');
	return `---\n${yaml}\n---\n\n${doc.markdownText ?? ''}`;
}

try {
	const docs = await pull();
	await mkdir(OUT, { recursive: true });
	// Clear previously pulled pages, but keep the committed index.mdx (it's .mdx,
	// the pulled files are .md) so the section + sidebar exist even with zero docs.
	for (const file of await readdir(OUT)) {
		if (file.endsWith('.md')) await unlink(join(OUT, file));
	}
	for (const doc of docs) {
		await writeFile(join(OUT, `${doc.slug}.md`), toMarkdownFile(doc), 'utf-8');
	}
	console.log(`[pull-orimora] Pulled ${docs.length} Praxistipp(s) from Orimora into ${OUT}`);
} catch (err) {
	console.warn(
		`[pull-orimora] Pull failed (${err.message}) — building with existing content. ` +
			'This is intentional: an Orimora outage must not break the docs build.'
	);
	process.exit(0);
}
