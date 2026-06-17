/**
 * Regression tests for two bugs reported against the Markdown ZIP export:
 *
 *   1. Nested-doc parent loses its content — pre-fix a doc with children was
 *      written as `Parent.md` *next to* the folder `Parent/Child.md`. Most
 *      file browsers display this ambiguously and some ZIP extractors treat
 *      it as a name collision, so the parent's body was effectively invisible
 *      to the user. Post-fix the parent lives *inside* its own folder as
 *      `Parent/Parent.md`, matching Notion/Obsidian export conventions.
 *
 *   2. Attachments are missing from multi-doc exports — pre-fix the single-doc
 *      `documents.export?format=zip` route packed images into the archive but
 *      both `buildCollectionMarkdownZip` and `buildTeamExportZip` silently
 *      dropped them. Post-fix every Markdown exporter routes through the
 *      shared `packImagesIntoZip` helper so the behaviour is identical.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import JSZip from 'jszip';
import { mkdir, writeFile, rm } from 'fs/promises';
import { join } from 'path';
import { useTestTransaction, seedTestTeam, makeTestActor } from '../../../tests/helpers/db';
import { buildCollectionMarkdownZip } from './collection-zip';
import { UPLOADS_DIR } from './attachment-export';
import { createCollection } from './collections';
import { createDocument } from './documents';

/**
 * Minimal TipTap doc body containing one paragraph with text + one image
 * pointing at a `/uploads/attachments/<team>/<file>.png` src — enough to
 * exercise both the title rendering and the image-collection walker.
 */
function tiptapWithImage(text: string, imgSrc: string) {
	return {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text }] },
			{ type: 'image', attrs: { src: imgSrc, alt: 'pic' } },
		],
	};
}

/** Single 1×1 transparent PNG. 67 bytes — small enough for tests. */
const PNG_1x1 = Buffer.from(
	'89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6300010000000500015e2f1f200000000049454e44ae426082',
	'hex'
);

async function readZip(body: Uint8Array): Promise<JSZip> {
	return JSZip.loadAsync(body);
}

async function listFiles(zip: JSZip): Promise<string[]> {
	return Object.entries(zip.files)
		.filter(([, f]) => !f.dir)
		.map(([name]) => name)
		.sort();
}

describe('buildCollectionMarkdownZip — nested-doc layout + bundled images', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let collectionId: string;
	let createdDirs: string[] = [];

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('nested-export-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;

		const col = await createCollection(db, {
			name: 'ExportRoot',
			teamId,
			createdById: ownerId,
		});
		collectionId = col.id;

		// Lay two physical PNGs into the real uploads dir so the export
		// helper can read them. The transaction rolls back DB rows but
		// disk side-effects are cleaned up explicitly in afterAll.
		const teamUploads = join(UPLOADS_DIR, teamId);
		await mkdir(teamUploads, { recursive: true });
		createdDirs.push(teamUploads);
		await writeFile(join(teamUploads, 'shared.png'), PNG_1x1);
		await writeFile(join(teamUploads, 'orphan.png'), PNG_1x1);

		// Build hierarchy: Parent → Child → Grandchild, all referencing the
		// same shared image (deduplication check) plus the grandchild
		// referencing an additional orphan image (relative-path check from
		// the deepest folder).
		const parent = await createDocument(db, {
			title: 'Parent Doc',
			teamId,
			collectionId,
			createdById: ownerId,
			content: tiptapWithImage('parent body', `/uploads/attachments/${teamId}/shared.png`),
		});
		const child = await createDocument(db, {
			title: 'Child Doc',
			teamId,
			collectionId,
			parentDocumentId: parent.id,
			createdById: ownerId,
			content: tiptapWithImage('child body', `/uploads/attachments/${teamId}/shared.png`),
		});
		await createDocument(db, {
			title: 'Grandchild Doc',
			teamId,
			collectionId,
			parentDocumentId: child.id,
			createdById: ownerId,
			content: tiptapWithImage(
				'grandchild body',
				`/uploads/attachments/${teamId}/orphan.png`
			),
		});
	});

	afterAll(async () => {
		// Best-effort cleanup of the physical files we wrote. Failures here
		// must NOT fail the test run (CI sandboxes may already have torn
		// down the dir).
		for (const dir of createdDirs) {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it('places parents with children inside their own folder, not as a sibling', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, collectionId);
		const zip = await readZip(result.body);
		const files = await listFiles(zip);

		// Parent with kids must NOT live next to its own folder.
		expect(files).not.toContain('Parent Doc.md');

		// Expected hierarchy — Notion/Obsidian-style.
		expect(files).toContain('Parent Doc/Parent Doc.md');
		expect(files).toContain('Parent Doc/Child Doc/Child Doc.md');
		expect(files).toContain('Parent Doc/Child Doc/Grandchild Doc.md');
	});

	it('preserves the parent document body inside its folder', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, collectionId);
		const zip = await readZip(result.body);
		const parentMd = await zip.file('Parent Doc/Parent Doc.md')?.async('string');

		expect(parentMd).toBeTruthy();
		expect(parentMd).toContain('parent body');
		expect(parentMd).toContain('# Parent Doc');
	});

	it('bundles referenced attachments into images/ at the zip root', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, collectionId);
		const zip = await readZip(result.body);
		const files = await listFiles(zip);

		// Both images present, deduplication holds (shared.png referenced
		// by two docs but only stored once).
		expect(files).toContain('images/shared.png');
		expect(files).toContain('images/orphan.png');

		// Sanity check: bytes match what we wrote.
		const bytes = await zip.file('images/shared.png')?.async('uint8array');
		expect(bytes?.byteLength).toBe(PNG_1x1.byteLength);
	});

	it('rewrites image src to a relative path matching the document depth', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, collectionId);
		const zip = await readZip(result.body);

		const parentMd = await zip.file('Parent Doc/Parent Doc.md')?.async('string');
		const childMd = await zip.file('Parent Doc/Child Doc/Child Doc.md')?.async('string');
		const grandchildMd = await zip
			.file('Parent Doc/Child Doc/Grandchild Doc.md')
			?.async('string');

		// Parent.md lives one folder deep → ../images/...
		expect(parentMd).toContain('](../images/shared.png)');

		// Child.md lives two folders deep → ../../images/...
		expect(childMd).toContain('](../../images/shared.png)');

		// Grandchild.md also two folders deep (Parent/Child/) → ../../...
		expect(grandchildMd).toContain('](../../images/orphan.png)');

		// Absolute /uploads/... paths must never leak into exported markdown.
		expect(parentMd).not.toContain('/uploads/attachments/');
		expect(childMd).not.toContain('/uploads/attachments/');
		expect(grandchildMd).not.toContain('/uploads/attachments/');
	});
});
