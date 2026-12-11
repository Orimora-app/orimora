/**
 * A key limited to listed collections creates nothing outside them (AK-L-6):
 * no collection over REST, no document without a collection over MCP. Before,
 * such a key could create things it was then unable to reach.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { collections, documents } from '#lib/server/db/schema/index.ts';
import { createKey } from '#lib/server/services/api-key-management.ts';
import { validateApiKey } from '#lib/server/services/api-keys.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { POST as createCollectionRoute } from '../../../routes/api/v1/collections/+server';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../tests/helpers/mock-api-event';
import { createMcpServer } from './server';

describe('a key limited to collections', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let grantedId: string;
	let admin: Awaited<ReturnType<typeof seedTestTeam>>['user'];
	let limitedToken: string;
	let openToken: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('limited-key-' + Date.now(), db);
		teamId = seeded.team.id;
		admin = seeded.user;
		grantedId = (await createCollection(db, { name: 'Granted', teamId, createdById: admin.id }))
			.id;

		const context = {
			actor: {
				userId: admin.id,
				teamId,
				isSystemAdmin: true,
				capabilities: new Set<never>(),
			},
			ipAddress: null,
		};
		const limited = await createKey(db, context, {
			name: 'Limited',
			scopes: ['read', 'write'],
			reach: [{ collectionId: grantedId, access: 'read_write' }],
		});
		const open = await createKey(db, context, {
			name: 'Open',
			scopes: ['read', 'write'],
			reach: 'all',
		});
		if (!limited.ok || !open.ok) throw new Error('could not create the test keys');
		limitedToken = limited.key.token;
		openToken = open.key.token;
	}, 30_000);

	async function mcpClient(token: string): Promise<Client> {
		const { server } = await createMcpServer(getDb(), (await validateApiKey(getDb(), token))!);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1.0.0' });
		await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
		return client;
	}
	const createDocument = async (token: string, args: Record<string, unknown>) =>
		(await mcpClient(token)).callTool({ name: 'create_document', arguments: args });
	const documentsTitled = (title: string) =>
		getDb()
			.select({ collectionId: documents.collectionId })
			.from(documents)
			.where(and(eq(documents.teamId, teamId), eq(documents.title, title)));
	const postCollection = async (token: string, name: string) =>
		createCollectionRoute(
			await createApiRequestEventAsync({
				db: getDb(),
				user: admin,
				method: 'POST',
				path: '/api/v1/collections',
				authBearer: token,
				body: { name },
			})
		);
	const collectionsNamed = (name: string) =>
		getDb()
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.teamId, teamId),
					eq(collections.name, name),
					isNull(collections.deletedAt)
				)
			);

	it('should not create a collection over REST', async () => {
		const res = await postCollection(limitedToken, 'Beyond the grants');

		expect(res.status).toBe(403);
		expect(await collectionsNamed('Beyond the grants')).toHaveLength(0);
	});

	it('should not create a document without a collection over MCP', async () => {
		const result = await createDocument(limitedToken, { title: 'Unfiled by limited key' });

		expect(result.isError).toBe(true);
		expect(await documentsTitled('Unfiled by limited key')).toHaveLength(0);
	});

	it('should create a document in a collection it was granted', async () => {
		const result = await createDocument(limitedToken, {
			title: 'Filed by limited key',
			collectionId: grantedId,
		});

		expect(result.isError).toBeFalsy();
		expect(await documentsTitled('Filed by limited key')).toEqual([
			{ collectionId: grantedId },
		]);
	});

	it('should leave a key without limits free to do both', async () => {
		const res = await postCollection(openToken, 'By the open key');
		const result = await createDocument(openToken, { title: 'Unfiled by open key' });

		expect(res.status).toBe(201);
		expect(result.isError).toBeFalsy();
		expect(await documentsTitled('Unfiled by open key')).toEqual([{ collectionId: null }]);
	});
});
