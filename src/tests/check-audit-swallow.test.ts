/**
 * Gate test for the audit check (S0-7, blocking): an audit write that swallows
 * its own failure is flagged; one that may fail its operation is not.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanSwallowedAuditWrites } from '../../scripts/check-audit-swallow.mjs';

describe('audit gate scanner: no swallowed audit writes (S0-7)', () => {
	let root: string;
	let dir: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'audit-gate-'));
		dir = join(root, 'src', 'routes');
		await mkdir(dir, { recursive: true });
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	const scan = () => scanSwallowedAuditWrites({ root });

	it('should flag a write followed by an empty catch, across lines', async () => {
		await writeFile(
			join(dir, 'a.ts'),
			`await logAuditEvent(db, {\n\taction: 'x',\n\tmetadata: { a: f(1) },\n}).catch(() => {});`
		);

		expect(scan()).toEqual(['src/routes/a.ts:1 (followed by .catch())']);
	});

	it('should flag a write that is not awaited', async () => {
		await writeFile(join(dir, 'a.ts'), `foo();\nvoid logAuditEvent(db, params);`);

		expect(scan()).toEqual(['src/routes/a.ts:2 (not awaited)']);
	});

	it('should flag a write in its own try block', async () => {
		await writeFile(
			join(dir, 'a.ts'),
			`try {\n\tawait logAuditEvent(db, params);\n} catch (err) {\n\tlog(err);\n}`
		);

		expect(scan()).toEqual(['src/routes/a.ts:2 (in a try whose catch does not throw)']);
	});

	it('should flag a write deeper in a try whose catch only logs', async () => {
		await writeFile(
			join(dir, 'a.ts'),
			[
				`try {`,
				`\tconst revoked = await revoke(db, token);`,
				`\tif (revoked) {`,
				`\t\tawait logAuditEvent(db, { teamId: revoked.teamId });`,
				`\t}`,
				`} catch (err) {`,
				`\tlogger.error('failed', { error: err });`,
				`}`,
			].join('\n')
		);

		expect(scan()).toEqual(['src/routes/a.ts:4 (in a try whose catch does not throw)']);
	});

	it('should accept a write in a try whose catch throws, or that has only a finally', async () => {
		await writeFile(
			join(dir, 'a.ts'),
			[
				`try {`,
				`\tawait db.transaction(async (tx) => {`,
				`\t\tawait logAuditEvent(tx, params);`,
				`\t});`,
				`} catch (err) {`,
				`\tif (isUnique(err)) throw new DomainError('exists');`,
				`\tthrow err;`,
				`}`,
				`try {`,
				`\tawait logAuditEvent(db, params);`,
				`} finally {`,
				`\trelease();`,
				`}`,
			].join('\n')
		);

		expect(scan()).toEqual([]);
	});

	it('should accept a write that may fail its operation, and the best-effort helper', async () => {
		await writeFile(
			join(dir, 'a.ts'),
			[
				`import { logAuditEvent } from './audit';`,
				`await db.transaction(async (tx) => {`,
				`\tawait update(tx);`,
				`\tawait logAuditEvent(tx, params);`,
				`});`,
				`await auditBestEffort(db, params);`,
				`const later = () => logAuditEvent(db, params);`,
				`export async function f() {\n\treturn logAuditEvent(db, params);\n}`,
			].join('\n')
		);

		expect(scan()).toEqual([]);
	});

	it('should ignore test files', async () => {
		await writeFile(join(dir, 'a.test.ts'), `logAuditEvent(db, params).catch(() => {});`);

		expect(scan()).toEqual([]);
	});
});
