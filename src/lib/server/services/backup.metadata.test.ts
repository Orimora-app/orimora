/**
 * P0-7 (audit 2026-06-19): loadMetadata used `catch {}`, so a corrupt/unreadable
 * metadata file silently read as "no backups ever" — masking the backup history.
 * The fix keeps first-run (ENOENT) silent but surfaces a genuinely broken file
 * via logger + error tracker. Pure filesystem + tracker-seam test, no DB.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMetadata } from './backup';

const TRACKER_KEY = Symbol.for('orimora.observability.errorTracker');
const METADATA_FILE = '.backup-metadata.json';

describe('loadMetadata — corrupt metadata is surfaced, not swallowed (P0-7)', () => {
	let messages: string[];
	let previous: unknown;
	let dir: string;

	beforeEach(async () => {
		messages = [];
		const g = globalThis as Record<symbol, unknown>;
		previous = g[TRACKER_KEY];
		g[TRACKER_KEY] = {
			enabled: true,
			captureException: () => {},
			captureMessage: (msg: string) => messages.push(msg),
		};
		dir = await mkdtemp(join(tmpdir(), 'ori-backup-'));
	});

	afterEach(async () => {
		(globalThis as Record<symbol, unknown>)[TRACKER_KEY] = previous;
		await rm(dir, { recursive: true, force: true });
	});

	it('reports a corrupt metadata file and returns empty', async () => {
		await writeFile(join(dir, METADATA_FILE), '{ this is not json', 'utf-8');

		const meta = await loadMetadata(dir);

		expect(meta).toEqual({ lastRun: null, history: [] });
		expect(messages).toContain('Backup metadata unreadable');
	});

	it('stays silent on first run (missing file)', async () => {
		// empty dir → readFile throws ENOENT → expected, no alarm
		const meta = await loadMetadata(dir);

		expect(meta).toEqual({ lastRun: null, history: [] });
		expect(messages).toHaveLength(0);
	});

	it('returns parsed metadata when the file is valid', async () => {
		const valid = { lastRun: '2026-06-19T00:00:00.000Z', history: [] };
		await writeFile(join(dir, METADATA_FILE), JSON.stringify(valid), 'utf-8');

		const meta = await loadMetadata(dir);

		expect(meta.lastRun).toBe(valid.lastRun);
		expect(messages).toHaveLength(0);
	});
});
