/**
 * scripts/login-link.mjs — the operator sign-in link.
 *
 * The script is standalone (plain SQL, its own copy of the token hashing), so
 * the integration part issues a link with it and redeems that link through the
 * app's real `verifyMagicLink`. If the table, the hash derivation or the
 * secret handling ever drift apart, this fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { eq } from 'drizzle-orm';
import {
	ISSUED_BY_OPERATOR,
	LOGIN_LINK_TTL_MS,
	LoginLinkError,
	hashToken,
	issueLoginLink,
} from '../../scripts/login-link.mjs';
import { cleanupTeam, getSharedTestDb, seedTestTeam } from './helpers/db';
import { magicLinkTokens, users } from '#lib/server/db/schema/index.ts';
import { verifyMagicLink } from '#lib/server/auth/magic-link.ts';
import { config } from '#lib/server/config.ts';

type Row = Record<string, unknown>;

/** Stand-in for the `postgres` client: answers by the text of the query. */
function fakeSql(state: { user?: Row; anyUser?: boolean }) {
	const inserted: unknown[][] = [];
	const sql = async (strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> => {
		const text = strings.join('?');
		if (text.includes('from users where email')) return state.user ? [state.user] : [];
		if (text.includes('from users limit 1')) return state.anyUser ? [{ one: 1 }] : [];
		if (text.includes('insert into magic_link_tokens')) {
			inserted.push(values);
			return [];
		}
		throw new Error(`unexpected query: ${text}`);
	};
	return { sql: sql as unknown as Parameters<typeof issueLoginLink>[0], inserted };
}

const base = { secret: 's3cret', appUrl: 'https://wiki.example.com/' };

describe('login-link — rules', () => {
	it('issues a link for an existing account and stores only the hash', async () => {
		const { sql, inserted } = fakeSql({
			user: { id: 'u1', suspended_at: null },
			anyUser: true,
		});
		const now = new Date('2026-11-20T10:00:00Z');

		const link = await issueLoginLink(sql, { ...base, email: '  Admin@Example.com ', now });

		const token = new URL(link.url).searchParams.get('token') ?? '';
		expect(link.url.startsWith('https://wiki.example.com/verify?token=')).toBe(true);
		expect(token).toMatch(/^[0-9a-f]{64}$/);
		expect(link.firstAccount).toBe(false);
		expect(link.expiresAt.getTime() - now.getTime()).toBe(LOGIN_LINK_TTL_MS);
		expect(inserted).toEqual([
			['admin@example.com', hashToken(token, 's3cret'), link.expiresAt, ISSUED_BY_OPERATOR],
		]);
		expect(JSON.stringify(inserted)).not.toContain(token);
	});

	it('issues a link for any address while no account exists', async () => {
		const { sql, inserted } = fakeSql({ anyUser: false });

		const link = await issueLoginLink(sql, { ...base, email: 'first@example.com' });

		expect(link.firstAccount).toBe(true);
		expect(inserted).toHaveLength(1);
	});

	it('with INITIAL_ADMIN_EMAIL set, issues the first link for that address only', async () => {
		const { sql, inserted } = fakeSql({ anyUser: false });
		const named = { ...base, initialAdminEmail: '  Owner@Example.com ' };

		const link = await issueLoginLink(sql, { ...named, email: 'owner@EXAMPLE.com' });
		const refused = await issueLoginLink(sql, { ...named, email: 'other@example.com' }).catch(
			(err: unknown) => err
		);

		expect(link.firstAccount).toBe(true);
		expect(inserted).toHaveLength(1);
		expect(refused).toMatchObject({
			name: 'LoginLinkError',
			code: 'FIRST_ACCOUNT_RESTRICTED',
		});
		// T7: the output must not tell a stranger which address is expected.
		expect((refused as Error).message.toLowerCase()).not.toContain('owner@example.com');
	});

	it('ignores INITIAL_ADMIN_EMAIL once accounts exist', async () => {
		const { sql, inserted } = fakeSql({
			user: { id: 'u1', suspended_at: null },
			anyUser: true,
		});

		const link = await issueLoginLink(sql, {
			...base,
			initialAdminEmail: 'owner@example.com',
			email: 'member@example.com',
		});

		expect(link.firstAccount).toBe(false);
		expect(inserted).toHaveLength(1);
	});

	it('refuses an unknown address once accounts exist, and writes nothing', async () => {
		const { sql, inserted } = fakeSql({ anyUser: true });

		await expect(
			issueLoginLink(sql, { ...base, email: 'stranger@example.com' })
		).rejects.toMatchObject({ name: 'LoginLinkError', code: 'UNKNOWN_EMAIL' });
		expect(inserted).toEqual([]);
	});

	it('refuses a suspended account', async () => {
		const { sql, inserted } = fakeSql({
			user: { id: 'u1', suspended_at: new Date() },
			anyUser: true,
		});

		await expect(
			issueLoginLink(sql, { ...base, email: 'gone@example.com' })
		).rejects.toMatchObject({ code: 'SUSPENDED' });
		expect(inserted).toEqual([]);
	});

	it('refuses to run without the secret or the app URL, before touching the database', async () => {
		const { sql } = fakeSql({});
		const untouched = (() => {
			throw new Error('must not query');
		}) as unknown as typeof sql;

		await expect(
			issueLoginLink(untouched, { email: 'a@example.com', secret: '', appUrl: 'https://x' })
		).rejects.toBeInstanceOf(LoginLinkError);
		await expect(
			issueLoginLink(untouched, { email: 'a@example.com', secret: 'x', appUrl: '' })
		).rejects.toMatchObject({ code: 'MISSING_CONFIG' });
		await expect(
			issueLoginLink(sql, { ...base, email: 'not-an-address' })
		).rejects.toMatchObject({
			code: 'INVALID_EMAIL',
		});
	});
});

describe('login-link — redeemed by the app (Integration)', () => {
	const sql = postgres(
		process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase',
		{ max: 1, onnotice: () => {} }
	);
	const db = getSharedTestDb();
	let teamId: string;
	let email: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('login-link-' + Date.now());
		teamId = seeded.team.id;
		email = seeded.user.email;
	});

	afterAll(async () => {
		await db.delete(magicLinkTokens).where(eq(magicLinkTokens.email, email));
		await cleanupTeam(teamId);
		await sql.end({ timeout: 5 });
	});

	const issue = (now?: Date) =>
		issueLoginLink(sql, { email, secret: config.magicLinkSecret, appUrl: config.appUrl, now });
	const tokenOf = (url: string) => new URL(url).searchParams.get('token') ?? '';

	it('is accepted once by verifyMagicLink and marked as operator-issued', async () => {
		const link = await issue();

		const first = await verifyMagicLink(db, tokenOf(link.url));
		const second = await verifyMagicLink(db, tokenOf(link.url));

		expect(first).toMatchObject({ email, isNewUser: false, issuedByOperator: true });
		expect(second).toBeNull();
	});

	it('is rejected after its 15 minutes', async () => {
		const link = await issue(new Date(Date.now() - LOGIN_LINK_TTL_MS - 1000));

		expect(await verifyMagicLink(db, tokenOf(link.url))).toBeNull();
	});

	it('is refused for a suspended account', async () => {
		await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.email, email));

		await expect(issue()).rejects.toMatchObject({ code: 'SUSPENDED' });
	});
});
