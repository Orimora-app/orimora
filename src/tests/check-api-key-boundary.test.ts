/**
 * Gate test for the API-key boundary: a raw key write imported outside the
 * management service is flagged; the service itself and unrelated imports
 * from the same modules are not.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanApiKeyBoundary } from '../../scripts/check-api-key-boundary.mjs';

describe('API-key boundary gate scanner', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'api-key-gate-'));
		const services = join(root, 'src', 'lib', 'server', 'services');
		const routes = join(root, 'src', 'routes', 'api');
		await mkdir(services, { recursive: true });
		await mkdir(routes, { recursive: true });

		await writeFile(
			join(routes, 'bad.ts'),
			`import {\n\tlistApiKeys,\n\tcreateApiKey as mint,\n} from '#lib/server/services/api-keys.ts';\nimport { setCollectionScopes } from '#lib/server/services/api-key-access.ts';`
		);
		await writeFile(
			join(routes, 'good.ts'),
			`import { listApiKeys, validateApiKey } from '#lib/server/services/api-keys.ts';\nimport { createKey } from '#lib/server/services/api-key-management.ts';`
		);
		await writeFile(
			join(services, 'api-key-management.ts'),
			`import { createApiKey, revokeApiKey } from './api-keys';`
		);
		await writeFile(join(routes, 'bad.test.ts'), `import { createApiKey } from './api-keys';`);
		await writeFile(
			join(routes, 'reads-map.ts'),
			`import { loadAccessMap, canRead, getDocumentOverrides } from '#lib/server/services/api-key-access.ts';`
		);
		await writeFile(
			join(services, 'api-key-reach.ts'),
			`import { loadAccessMap, canRead } from './api-key-access';`
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('should flag raw key writes outside the management service only', () => {
		const violations = scanApiKeyBoundary({ root });

		const writes = violations.filter((v) => v.startsWith('src/routes/api/bad.ts'));
		expect(writes).toHaveLength(2);
		expect(writes[0]).toContain('createApiKey');
		expect(writes[1]).toContain('setCollectionScopes');
	});

	it('should flag reading the access map outside the reach module only', () => {
		const reads = scanApiKeyBoundary({ root })
			.filter((v) => v.startsWith('src/routes/api/reads-map.ts'))
			.map((v) => v.split(': ')[1]?.split(' ')[0]);

		expect(reads.sort()).toEqual(['canRead', 'loadAccessMap']);
	});
});
