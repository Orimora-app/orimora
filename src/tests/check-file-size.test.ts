/**
 * Gate test for the file-size monolith check. Verifies the pure scanner so the
 * ratchet cannot silently rot: a new oversized file is flagged, a baselined file
 * may only shrink, a graduated file (now under threshold) and a vanished file
 * surface as stale, and test files are skipped.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanFileSizes } from '../../scripts/check-file-size.mjs';

/** A file with exactly `n` lines (n newline characters). */
function lines(n: number): string {
	return Array.from({ length: n }, () => 'x').join('\n') + '\n';
}

describe('file-size monolith gate scanner', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'fs-gate-'));
		const dir = join(root, 'src');
		await mkdir(dir, { recursive: true });

		await writeFile(join(dir, 'big.ts'), lines(600)); // new + over threshold
		await writeFile(join(dir, 'small.ts'), lines(100)); // under threshold
		await writeFile(join(dir, 'grew.ts'), lines(520)); // baselined, grew past ceiling
		await writeFile(join(dir, 'graduated.ts'), lines(400)); // baselined, now under threshold
		await writeFile(join(dir, 'skip.test.ts'), lines(600)); // test file, skipped
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	const baseline = { 'src/grew.ts': 500, 'src/graduated.ts': 600, 'src/gone.ts': 700 };

	it('flags a new file over the threshold, not baselined ones', () => {
		const { overThreshold } = scanFileSizes({
			root,
			scanDirs: ['src'],
			threshold: 500,
			baseline,
		});
		expect(overThreshold.map((f) => f.file)).toEqual(['src/big.ts']);
	});

	it('flags a baselined file that grew past its ceiling', () => {
		const { grew } = scanFileSizes({ root, scanDirs: ['src'], threshold: 500, baseline });
		expect(grew).toEqual([{ file: 'src/grew.ts', lines: 520, ceiling: 500 }]);
	});

	it('reports graduated and vanished baseline entries as stale', () => {
		const { graduated, missing } = scanFileSizes({
			root,
			scanDirs: ['src'],
			threshold: 500,
			baseline,
		});
		expect(graduated).toEqual(['src/graduated.ts']);
		expect(missing).toEqual(['src/gone.ts']);
	});

	it('skips test files entirely', () => {
		const { sizes } = scanFileSizes({ root, scanDirs: ['src'], threshold: 500, baseline });
		expect(sizes).not.toHaveProperty('src/skip.test.ts');
		expect(sizes).toHaveProperty('src/big.ts');
	});
});
