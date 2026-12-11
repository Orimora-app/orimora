/**
 * Settings → Developers: the `createApiKey` action. A key is created together
 * with its collection access, never with more than its issuer holds, and a
 * required re-verification comes back as a failure naming the usable factors.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	apiKeys,
	apiKeyCollectionScopes,
	auditEvents,
	collections,
	users,
	webauthnCredentials,
} from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { signStepUp, STEP_UP_COOKIE } from '#lib/server/auth/step-up.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../../tests/helpers/db';
import { actions } from './+page.server';

let counter = 0;

describe('Settings → Developers: createApiKey action', () => {
	const { getDb } = useTestTransaction();

	async function seed() {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam(`dev-page-${++counter}-${Date.now()}`, db);
		const member = takeFirst(
			await db
				.insert(users)
				.values({
					email: `dev-member-${counter}-${Date.now()}@example.com`,
					name: 'Member',
					teamId: team.id,
					isSystemAdmin: false,
				})
				.returning()
		);
		const open = await createCollection(db, {
			name: 'Open',
			teamId: team.id,
			createdById: admin.id,
		});
		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId: team.id,
			createdById: admin.id,
		});
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restricted.id));
		return { db, team, member, openId: open.id, restrictedId: restricted.id };
	}

	type Ctx = Awaited<ReturnType<typeof seed>>;

	function submit(
		ctx: Ctx,
		fields: Array<[string, string]>,
		opts: { capabilities?: Capability[]; cookie?: string } = {}
	) {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		return actions.createApiKey!({
			request: new Request('http://localhost/settings/developers', { method: 'POST', body }),
			locals: {
				db: ctx.db,
				user: {
					id: ctx.member.id,
					teamId: ctx.team.id,
					email: ctx.member.email,
					isSystemAdmin: false,
				},
				session: { id: 'sess-dev', userId: ctx.member.id },
				capabilities: new Set<Capability>(opts.capabilities ?? ['developer.api_key']),
			},
			cookies: { get: (name: string) => (name === STEP_UP_COOKIE ? opts.cookie : undefined) },
			getClientAddress: () => '203.0.113.41',
		} as never);
	}

	const keysOf = (ctx: Ctx) =>
		ctx.db.select().from(apiKeys).where(eq(apiKeys.userId, ctx.member.id));

	it('should create a key that acts as its owner when no collections are selected', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [
			['name', 'Everything'],
			['scopes', 'read'],
			['accessMode', 'all'],
		]);

		expect(result).toMatchObject({ apiKeySuccess: true, newKeyName: 'Everything' });
		const [key] = await keysOf(ctx);
		expect(key).toMatchObject({ restrictedMode: false, scopes: ['read'] });
	});

	it('should create a key limited to the selected collections, in one step', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [
			['name', 'Selected'],
			['scopes', 'read'],
			['scopes', 'write'],
			['accessMode', 'selected'],
			[`collection:${ctx.openId}`, 'read'],
			[`collection:${ctx.restrictedId}`, 'none'],
		]);

		expect(result).toMatchObject({ apiKeySuccess: true });
		const key = takeFirst(await keysOf(ctx));
		expect(key.restrictedMode).toBe(true);
		const scopes = await ctx.db
			.select()
			.from(apiKeyCollectionScopes)
			.where(eq(apiKeyCollectionScopes.apiKeyId, key.id));
		expect(scopes.map((s) => [s.collectionId, s.access])).toEqual([[ctx.openId, 'read']]);
	});

	it('should record the creation in the audit log, without the token', async () => {
		const ctx = await seed();

		const result = (await submit(ctx, [
			['name', 'Audited'],
			['accessMode', 'selected'],
			[`collection:${ctx.openId}`, 'read_write'],
		])) as { newToken: string };

		const events = await ctx.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.actorId, ctx.member.id));
		const created = events.find((e) => e.action === 'api_key.create');
		expect(created?.metadata).toMatchObject({ restrictedMode: true, collectionCount: 1 });
		expect(JSON.stringify(events)).not.toContain(result.newToken);
	});

	it('should refuse a collection the user cannot access, and create no key', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [
			['name', 'Too much'],
			['accessMode', 'selected'],
			[`collection:${ctx.restrictedId}`, 'read'],
		]);

		expect(result).toMatchObject({
			status: 403,
			data: { apiKeyError: 'collection_not_allowed' },
		});
		expect(await keysOf(ctx)).toHaveLength(0);
	});

	it('should ask for a choice when "selected" names no collection', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [
			['name', 'Nothing'],
			['accessMode', 'selected'],
			[`collection:${ctx.openId}`, 'none'],
		]);

		expect(result).toMatchObject({ status: 400, data: { apiKeyError: 'no_collections' } });
		expect(await keysOf(ctx)).toHaveLength(0);
	});

	it('should refuse a key without a name', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [
			['name', '   '],
			['accessMode', 'all'],
		]);

		expect(result).toMatchObject({ status: 400, data: { apiKeyError: 'name_required' } });
	});

	it('should refuse a user who may not create keys', async () => {
		const ctx = await seed();

		const result = await submit(ctx, [['name', 'Nope']], { capabilities: [] });

		expect(result).toMatchObject({ status: 403, data: { apiKeyError: 'forbidden' } });
		expect(await keysOf(ctx)).toHaveLength(0);
	});

	describe('for a user whose only factor is a passkey', () => {
		async function seedWithPasskey() {
			const ctx = await seed();
			await ctx.db.insert(webauthnCredentials).values({
				userId: ctx.member.id,
				credentialId: `cred-${ctx.member.id}`,
				publicKey: 'base64-public-key',
				counter: 0,
				name: 'Test key',
			});
			return ctx;
		}

		it('should ask to re-verify with the passkey only, and create nothing yet', async () => {
			const ctx = await seedWithPasskey();

			const result = await submit(ctx, [
				['name', 'After passkey'],
				['accessMode', 'all'],
			]);

			// A failure: SvelteKit keeps the form's values for the retry.
			expect(result).toMatchObject({
				status: 403,
				data: { stepUpRequired: true, stepUpFactors: { totp: false, passkey: true } },
			});
			expect(await keysOf(ctx)).toHaveLength(0);
		});

		it('should create the key when the same form is sent again after re-verifying', async () => {
			const ctx = await seedWithPasskey();

			const result = await submit(
				ctx,
				[
					['name', 'After passkey'],
					['accessMode', 'all'],
				],
				{ cookie: signStepUp('sess-dev', 'passkey') }
			);

			expect(result).toMatchObject({ apiKeySuccess: true, newKeyName: 'After passkey' });
		});
	});
});
