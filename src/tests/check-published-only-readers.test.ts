/**
 * Gate test for the published-only reader check (L-AUDIT-2, blocking). Verifies
 * the pure scanner so the gate cannot silently rot: a content-returning,
 * API-key-reachable v1 reader that forgets `publishedOnly` is flagged; readers
 * that apply it, that return no content, or are allow-listed are not; and stale
 * allow-list entries surface.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanPublishedOnlyReaders } from '../../scripts/check-published-only-readers.mjs';

describe('published-only reader gate scanner (L-AUDIT-2)', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'po-gate-'));
		const dir = join(root, 'src/routes/api/v1');
		await mkdir(dir, { recursive: true });

		// Content + apiKey, no publishedOnly → violation.
		await writeFile(
			join(dir, 'bad.ts'),
			`const apiKey = event.locals.apiKey; return json({ md: tiptapJsonToMarkdown(doc.content) });`
		);
		// Content + apiKey + publishedOnly → OK.
		await writeFile(
			join(dir, 'good.ts'),
			`const apiKey = event.locals.apiKey; const s = apiKey?.publishedOnly ? 'published' : status; return json({ markdownText });`
		);
		// Returns content but never handles apiKey (cookie-only) → out of scope.
		await writeFile(
			join(dir, 'cookie-only.ts'),
			`return json({ md: tiptapJsonToMarkdown(doc.content) });`
		);
		// Handles apiKey but returns no content (metadata) → out of scope.
		await writeFile(
			join(dir, 'metadata.ts'),
			`const apiKey = event.locals.apiKey; return json({ data: collections });`
		);
		// Content + apiKey, no publishedOnly — only OK because allow-listed.
		await writeFile(
			join(dir, 'allowed.ts'),
			`const apiKey = event.locals.apiKey; return json({ md: tiptapJsonToMarkdown(doc.content) });`
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('flags a content+apiKey reader without publishedOnly; passes the others', () => {
		const { violations, skipped } = scanPublishedOnlyReaders({
			root,
			allowed: new Set(['src/routes/api/v1/allowed.ts']),
		});
		expect(violations).toEqual(['src/routes/api/v1/bad.ts']);
		expect(skipped).toEqual(['src/routes/api/v1/allowed.ts']);
	});

	it('does not flag publishedOnly-aware, cookie-only, or metadata-only readers', () => {
		const { violations } = scanPublishedOnlyReaders({
			root,
			allowed: new Set(['src/routes/api/v1/allowed.ts']),
		});
		expect(violations).not.toContain('src/routes/api/v1/good.ts');
		expect(violations).not.toContain('src/routes/api/v1/cookie-only.ts');
		expect(violations).not.toContain('src/routes/api/v1/metadata.ts');
	});

	it('reports a stale allow-list entry that no longer matches', () => {
		const { staleAllow } = scanPublishedOnlyReaders({
			root,
			allowed: new Set(['src/routes/api/v1/allowed.ts', 'src/routes/api/v1/metadata.ts']),
		});
		expect(staleAllow).toEqual(['src/routes/api/v1/metadata.ts']);
	});
});
