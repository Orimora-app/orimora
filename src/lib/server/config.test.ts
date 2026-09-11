import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * `databaseUrl` and `redisUrl` used to be the only config values with a silent
 * dev fallback. A production instance missing `DATABASE_URL` would start up and
 * then fail against `localhost:5433` with "connection refused", pointing the
 * operator at the wrong problem entirely.
 */

const PROD_SECRETS = {
	SESSION_SECRET: 'x'.repeat(64),
	MAGIC_LINK_SECRET: 'y'.repeat(64),
	LLM_ENCRYPTION_KEY: 'a'.repeat(64),
	PUBLISHING_ENCRYPTION_KEY: 'b'.repeat(64),
	APP_URL: 'https://example.com',
};

async function loadConfig(env: Record<string, string>): Promise<unknown> {
	vi.resetModules();
	vi.doMock('$env/dynamic/private', () => ({ env }));
	return (await import('./config')).config;
}

afterEach(() => {
	vi.doUnmock('$env/dynamic/private');
	vi.resetModules();
});

describe('config — connection URLs are required in production', () => {
	it('refuses to start without DATABASE_URL', async () => {
		await expect(
			loadConfig({ ...PROD_SECRETS, NODE_ENV: 'production', REDIS_URL: 'redis://r:6379' })
		).rejects.toThrow(/DATABASE_URL must be set in production/);
	});

	it('refuses to start without REDIS_URL', async () => {
		await expect(
			loadConfig({
				...PROD_SECRETS,
				NODE_ENV: 'production',
				DATABASE_URL: 'postgresql://u:p@db:5432/orimora',
			})
		).rejects.toThrow(/REDIS_URL must be set in production/);
	});

	it('never leaks the dev database into a production config', async () => {
		const config = (await loadConfig({
			...PROD_SECRETS,
			NODE_ENV: 'production',
			DATABASE_URL: 'postgresql://u:p@db:5432/orimora',
			REDIS_URL: 'redis://r:6379',
		})) as { databaseUrl: string; redisUrl: string };
		expect(config.databaseUrl).toBe('postgresql://u:p@db:5432/orimora');
		expect(config.databaseUrl).not.toContain('knowledgebase');
		expect(config.databaseUrl).not.toContain('kb_dev_password');
	});

	it('still falls back outside production, so a bare `yarn dev` works', async () => {
		const config = (await loadConfig({ NODE_ENV: 'development' })) as {
			databaseUrl: string;
			redisUrl: string;
		};
		expect(config.databaseUrl).toContain('localhost:5433');
		expect(config.redisUrl).toContain('localhost:6379');
	});
});
