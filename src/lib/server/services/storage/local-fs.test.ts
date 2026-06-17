import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { LocalFsStorage } from './local-fs';

describe('LocalFsStorage', () => {
	let root: string;
	let storage: LocalFsStorage;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'orimora-storage-'));
		storage = new LocalFsStorage(root, '/uploads');
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('put writes the bytes and creates parent directories', async () => {
		await storage.put('attachments/team1/file.png', Buffer.from('hello'), {
			contentType: 'image/png',
		});
		expect(await storage.exists('attachments/team1/file.png')).toBe(true);
		const onDisk = await readFile(join(root, 'attachments/team1/file.png'), 'utf8');
		expect(onDisk).toBe('hello');
	});

	it('publicUrl prefixes the key', () => {
		expect(storage.publicUrl('attachments/team1/file.png')).toBe(
			'/uploads/attachments/team1/file.png'
		);
	});

	it('delete removes the object and is idempotent', async () => {
		await storage.put('a/b.txt', Buffer.from('x'), { contentType: 'text/plain' });
		expect(await storage.exists('a/b.txt')).toBe(true);

		await storage.delete('a/b.txt');
		expect(await storage.exists('a/b.txt')).toBe(false);

		// A second delete on a now-missing key must not throw (idempotent).
		await expect(storage.delete('a/b.txt')).resolves.toBeUndefined();
	});

	it('put rejects a traversal key (T2)', async () => {
		await expect(
			storage.put('../escape.txt', Buffer.from('x'), { contentType: 'text/plain' })
		).rejects.toThrow(/escapes uploads root/);
	});

	it('delete refuses a traversal key and leaves outside files untouched (T2)', async () => {
		const sentinelName = `sentinel-${randomBytes(6).toString('hex')}.txt`;
		const sentinelPath = join(root, '..', sentinelName);
		await writeFile(sentinelPath, 'keep');
		try {
			// `../<name>` resolves outside the root → must be refused, not unlinked.
			await storage.delete(`../${sentinelName}`);
			expect(await readFile(sentinelPath, 'utf8')).toBe('keep');
		} finally {
			await rm(sentinelPath, { force: true });
		}
	});

	it('exists returns false for a traversal key', async () => {
		expect(await storage.exists('../../etc/passwd')).toBe(false);
	});

	it('list returns every key under a prefix (recursive, forward-slash)', async () => {
		await storage.put('attachments/t1/a.png', Buffer.from('a'), { contentType: 'image/png' });
		await storage.put('attachments/t2/b.png', Buffer.from('b'), { contentType: 'image/png' });
		await storage.put('avatars/c.png', Buffer.from('c'), { contentType: 'image/png' });

		const attach = (await storage.list('attachments/')).sort();
		expect(attach).toEqual(['attachments/t1/a.png', 'attachments/t2/b.png']);
		const all = (await storage.list('')).sort();
		expect(all).toContain('avatars/c.png');
		expect(all.length).toBe(3);
	});

	it('get reads the bytes back', async () => {
		await storage.put('x/y.bin', Buffer.from('payload'), {
			contentType: 'application/octet-stream',
		});
		expect((await storage.get('x/y.bin')).toString()).toBe('payload');
	});

	it('stat returns lastModified + size, and null for a missing key', async () => {
		await storage.put('a/b.txt', Buffer.from('hello'), { contentType: 'text/plain' });
		const s = await storage.stat('a/b.txt');
		expect(s?.size).toBe(5);
		expect(s?.lastModified).toBeInstanceOf(Date);
		expect(await storage.stat('does/not/exist.txt')).toBeNull();
	});
});
