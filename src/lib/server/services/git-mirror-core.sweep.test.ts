import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, rm, utimes, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepOrphanedGitMirrorDirs } from './git-mirror-core';

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

describe('sweepOrphanedGitMirrorDirs (F-22-011)', () => {
	it('removes stale orimora-git-* dirs, keeps recent ones and non-matching dirs', async () => {
		// An old orphaned working dir (mtime 2h ago) with a fake PAT-bearing config —
		// exactly what a SIGKILL/OOM during a publish leaves behind.
		const oldDir = await mkdtemp(join(tmpdir(), 'orimora-git-aaaaaaaa-'));
		await mkdir(join(oldDir, '.git'), { recursive: true });
		await writeFile(
			join(oldDir, '.git', 'config'),
			'url = https://oauth2:secret-pat@github.com/acme/repo'
		);
		const old = new Date(Date.now() - TWO_HOURS_MS);
		await utimes(oldDir, old, old);

		// A fresh dir (recent mtime) standing in for an in-flight publish.
		const freshDir = await mkdtemp(join(tmpdir(), 'orimora-git-bbbbbbbb-'));

		// An unrelated old dir that must never be touched (wrong prefix).
		const otherDir = await mkdtemp(join(tmpdir(), 'unrelated-'));
		await utimes(otherDir, old, old);

		try {
			const removed = await sweepOrphanedGitMirrorDirs(ONE_HOUR_MS);
			expect(removed).toBeGreaterThanOrEqual(1);

			await expect(stat(oldDir)).rejects.toBeDefined(); // stale → gone (PAT scrubbed)
			await expect(stat(freshDir)).resolves.toBeTruthy(); // recent → kept
			await expect(stat(otherDir)).resolves.toBeTruthy(); // wrong prefix → kept
		} finally {
			await Promise.all([
				rm(oldDir, { recursive: true, force: true }).catch(() => {}),
				rm(freshDir, { recursive: true, force: true }).catch(() => {}),
				rm(otherDir, { recursive: true, force: true }).catch(() => {}),
			]);
		}
	});

	it('keeps a dir younger than the max-age threshold', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'orimora-git-cccccccc-'));
		const oneHourAgo = new Date(Date.now() - ONE_HOUR_MS);
		await utimes(dir, oneHourAgo, oneHourAgo);
		try {
			// 24h threshold → a 1h-old dir is not orphaned yet.
			await sweepOrphanedGitMirrorDirs(24 * 60 * 60 * 1000);
			await expect(stat(dir)).resolves.toBeTruthy();
		} finally {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});
});
