/**
 * Gate test for the layering check (Phase 5: blocking). Ensures a direct DB
 * write in a route is flagged, while service calls and cookies.delete are not.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanRouteDbWrites } from '../../scripts/check-no-db-in-routes.mjs';

describe('layering gate scanner — no DB writes in routes (§6, Phase 5)', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'layer-gate-'));
		const dir = join(root, 'src', 'routes', 'api');
		await mkdir(dir, { recursive: true });

		// Direct DB write in a handler → violation.
		await writeFile(
			join(dir, 'bad.ts'),
			`export const POST = async ({ locals }) => { await locals.db.update(teams).set({}); };`
		);
		// Calls a service + cookies.delete → clean (not matched).
		await writeFile(
			join(dir, 'good.ts'),
			`export const POST = async ({ locals, cookies }) => {
				cookies.delete('session', { path: '/' });
				await updateTeam(locals.db, teamId, {});
			};`
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('flags a direct DB write and ignores service calls / cookies.delete', () => {
		const violations = scanRouteDbWrites({ root, scanDir: 'src/routes' });
		expect(violations).toEqual(['src/routes/api/bad.ts:1']);
	});
});
