import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalFsStorage } from './local-fs';
import { backfillStorage } from './backfill';

describe('backfillStorage', () => {
	let srcRoot: string;
	let destRoot: string;
	let source: LocalFsStorage;
	let dest: LocalFsStorage;

	beforeEach(async () => {
		srcRoot = await mkdtemp(join(tmpdir(), 'bf-src-'));
		destRoot = await mkdtemp(join(tmpdir(), 'bf-dest-'));
		source = new LocalFsStorage(srcRoot, '/uploads');
		dest = new LocalFsStorage(destRoot, '/uploads');
	});

	afterEach(async () => {
		await rm(srcRoot, { recursive: true, force: true });
		await rm(destRoot, { recursive: true, force: true });
	});

	it('copies all source objects to dest and reports counts + bytes', async () => {
		await source.put('attachments/t/a.png', Buffer.from('aaa'), { contentType: 'image/png' });
		await source.put('avatars/b.png', Buffer.from('bb'), { contentType: 'image/png' });

		const report = await backfillStorage(source, dest);
		expect(report).toMatchObject({ total: 2, copied: 2, skipped: 0, failed: 0, bytes: 5 });
		expect(await dest.exists('attachments/t/a.png')).toBe(true);
		expect((await dest.get('avatars/b.png')).toString()).toBe('bb');
	});

	it('is idempotent — a second run skips keys already in dest', async () => {
		await source.put('x/y.png', Buffer.from('x'), { contentType: 'image/png' });
		await backfillStorage(source, dest);

		const second = await backfillStorage(source, dest);
		expect(second.copied).toBe(0);
		expect(second.skipped).toBe(1);
	});

	it('dryRun reports what would copy without writing', async () => {
		await source.put('x/y.png', Buffer.from('x'), { contentType: 'image/png' });

		const report = await backfillStorage(source, dest, { dryRun: true });
		expect(report.copied).toBe(1);
		expect(await dest.exists('x/y.png')).toBe(false);
	});
});
