/**
 * Stand-in for `#lib/server/runtime-env.ts` (the private environment) – wired in as an alias in vitest.config.ts.
 * Reads from process.env (via .env.test or real environment variables).
 */
export const env: Record<string, string> = {
	DATABASE_URL:
		process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase',
	REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
	SESSION_SECRET: process.env.SESSION_SECRET ?? 'test-session-secret-min-32-characters-xxxx',
	MAGIC_LINK_SECRET:
		process.env.MAGIC_LINK_SECRET ?? 'test-magic-link-secret-min-32-characters-xxx',
	APP_URL: process.env.APP_URL ?? 'http://localhost:5173',
	NODE_ENV: 'test',
	SMTP_HOST: 'localhost',
	SMTP_PORT: '1025',
	SMTP_USER: '',
	SMTP_PASSWORD: '',
	SMTP_FROM: 'test@localhost',
};
