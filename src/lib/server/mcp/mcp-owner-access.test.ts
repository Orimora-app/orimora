/**
 * An API key acts as its owner, over the REAL MCP tool path (A3-H-14): a team
 * member who was not given a restricted collection cannot read, find, change,
 * move, copy or add to it through a key with every scope and no collection
 * limits. One case against every tool and resource.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { and, eq, like } from 'drizzle-orm';
import { attachments, collections, documents, users } from '../db/schema';
import { createCollection } from '../services/collections';
import { createDocument } from '../services/documents';
import { ensureGroupMembership } from '../services/system-group-membership';
import { bootstrapTeamGroups } from '../setup/bootstrapSystemGroups';
import type { ValidatedApiKey } from '../services/api-keys';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { createMcpServer } from './server';

const SECRET_TEXT = 'Confidential text';
const SECRET_TITLE = 'Secret doc';
const RESTRICTED_NAME = 'Restricted vault';
const TINY_PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('MCP: a full-access key of a member without access to a restricted collection', () => {
	const { getDb } = useTestTransaction();
	let client: Client;
	let teamId: string;
	let openId: string;
	let openDocId: string;
	let restrictedId: string;
	let secretId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('mcp-owner-' + Date.now(), db);
		teamId = team.id;
		await bootstrapTeamGroups(db, team.id);
		const member = takeFirst(
			await db
				.insert(users)
				.values({
					email: `mcp-member-${Date.now()}@example.com`,
					name: 'Member',
					teamId,
					isSystemAdmin: false,
				})
				.returning()
		);
		await ensureGroupMembership(db, { teamId, userId: member.id, defaultGroup: 'Editors' });

		openId = (await createCollection(db, { name: 'Open', teamId, createdById: admin.id })).id;
		openDocId = (
			await createDocument(db, {
				title: 'Open doc',
				teamId,
				createdById: member.id,
				collectionId: openId,
			})
		).id;
		restrictedId = (
			await createCollection(db, { name: RESTRICTED_NAME, teamId, createdById: admin.id })
		).id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedId));
		secretId = (
			await createDocument(db, {
				title: SECRET_TITLE,
				teamId,
				createdById: admin.id,
				collectionId: restrictedId,
				content: {
					type: 'doc',
					content: [
						{
							type: 'heading',
							attrs: { level: 2 },
							content: [{ type: 'text', text: 'Part' }],
						},
						{ type: 'paragraph', content: [{ type: 'text', text: SECRET_TEXT }] },
					],
				},
			})
		).id;

		// Every scope, no collection limits: the broadest key the member can hold.
		const auth = {
			id: 'key-owner-access',
			teamId,
			userId: member.id,
			name: 'Full access',
			scopes: ['read', 'write', 'admin'],
			restrictedMode: false,
			publishedOnly: false,
		} as unknown as ValidatedApiKey;
		const { server } = await createMcpServer(db, auth);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		client = new Client({ name: 'test', version: '1.0.0' });
		await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
	}, 30_000);

	/** Everything a call hands back, as text; a thrown protocol error counts as a refusal. */
	async function answer(run: () => Promise<unknown>): Promise<string> {
		try {
			return JSON.stringify(await run());
		} catch (err) {
			return `refused: ${err instanceof Error ? err.message : String(err)}`;
		}
	}
	const tool = (name: string, args: Record<string, unknown> = {}) =>
		answer(() => client.callTool({ name, arguments: args }));

	const leaks = (text: string) =>
		[SECRET_TEXT, SECRET_TITLE, RESTRICTED_NAME, secretId].filter((s) => text.includes(s));

	async function secretDoc() {
		return takeFirst(await getDb().select().from(documents).where(eq(documents.id, secretId)));
	}

	it('should still reach what the member may reach', async () => {
		expect(await tool('get_document', { id: openDocId })).toContain('Open doc');
	});

	it('should tell through get_document whether the content was confirmed recently', async () => {
		const text = await tool('get_document', { id: openDocId });

		expect(text).toContain('verifiedAt');
		expect(text).toMatch(/health[^}]*state[^}]*current[^}]*value[^}]*100/);
	});

	it.each([
		['search_documents by its text', 'search_documents', { query: 'Confidential' }],
		['search_documents by its title', 'search_documents', { query: 'Secret' }],
		['list_collections', 'list_collections', {}],
		['list_documents', 'list_documents', { limit: 100 }],
		[
			'list_documents_updated_since',
			'list_documents_updated_since',
			{ since: '2000-01-01T00:00:00Z' },
		],
		['recent_activity', 'recent_activity', { days: 30 }],
	] as const)('should not reveal it through %s', async (_label, name, args) => {
		expect(leaks(await tool(name, args))).toEqual([]);
	});

	it.each([
		['get_document', 'get_document', () => ({ id: secretId })],
		[
			'list_documents of that collection',
			'list_documents',
			() => ({ collectionId: restrictedId }),
		],
		[
			'search_documents in that collection',
			'search_documents',
			() => ({ query: 'text', collectionId: restrictedId }),
		],
		[
			'recent_activity of that collection',
			'recent_activity',
			() => ({ collectionId: restrictedId }),
		],
	] as const)('should not reveal it when asked by id through %s', async (_label, name, args) => {
		const text = await tool(name, args());

		expect(text).not.toContain(SECRET_TEXT);
		expect(text).not.toContain(SECRET_TITLE);
		expect(text).not.toContain(RESTRICTED_NAME);
	});

	it('should not reveal it through the resources', async () => {
		const listed = await answer(() => client.listResources());
		const doc = await answer(() =>
			client.readResource({ uri: `orimora://documents/${secretId}` })
		);
		const collection = await answer(() =>
			client.readResource({ uri: `orimora://collections/${restrictedId}` })
		);

		expect(leaks(listed)).toEqual([]);
		for (const text of [doc, collection]) {
			expect(text).not.toContain(SECRET_TEXT);
			expect(text).not.toContain(SECRET_TITLE);
			expect(text).not.toContain(RESTRICTED_NAME);
		}
	});

	it.each([
		[
			'update_document (title)',
			'update_document',
			() => ({ id: secretId, title: 'Taken over' }),
		],
		[
			'update_document (body)',
			'update_document',
			() => ({ id: secretId, markdown: 'Overwritten', force: true }),
		],
		[
			'append_to_document',
			'append_to_document',
			() => ({ id: secretId, markdown: 'appended' }),
		],
		[
			'prepend_to_document',
			'prepend_to_document',
			() => ({ id: secretId, markdown: 'prepended' }),
		],
		[
			'insert_after_heading',
			'insert_after_heading',
			() => ({ id: secretId, heading: 'Part', markdown: 'inserted' }),
		],
		[
			'patch_document',
			'patch_document',
			() => ({ id: secretId, oldStr: SECRET_TEXT, newStr: 'patched' }),
		],
		['assign_tags', 'assign_tags', () => ({ documentId: secretId, tags: ['planted'] })],
		['delete_document', 'delete_document', () => ({ id: secretId, confirm: true })],
		[
			'move_document out of it',
			'move_document',
			() => ({ id: secretId, collectionId: openId }),
		],
	] as const)('should not change it through %s', async (_label, name, args) => {
		const before = await secretDoc();

		const text = await tool(name, args());

		const after = await secretDoc();
		expect(text).not.toContain(SECRET_TEXT);
		expect({
			title: after.title,
			text: after.text,
			collectionId: after.collectionId,
			deletedAt: after.deletedAt,
			revision: after.revision,
		}).toEqual({
			title: before.title,
			text: before.text,
			collectionId: before.collectionId,
			deletedAt: before.deletedAt,
			revision: before.revision,
		});
	});

	it('should not copy it out', async () => {
		const text = await tool('copy_document', { id: secretId, collectionId: openId });

		expect(text).not.toContain(SECRET_TEXT);
		const copies = await getDb()
			.select({ id: documents.id })
			.from(documents)
			.where(and(eq(documents.teamId, teamId), like(documents.text, `%${SECRET_TEXT}%`)));
		expect(copies.map((c) => c.id)).toEqual([secretId]);
	});

	it('should not add to the restricted collection', async () => {
		await tool('create_document', { title: 'Planted', collectionId: restrictedId });
		await tool('move_document', { id: openDocId, collectionId: restrictedId });

		const inside = await getDb()
			.select({ id: documents.id })
			.from(documents)
			.where(eq(documents.collectionId, restrictedId));
		expect(inside.map((d) => d.id)).toEqual([secretId]);
	});

	it('should not attach an image to it', async () => {
		await tool('upload_image', {
			filename: 'a.png',
			documentId: secretId,
			dataBase64: TINY_PNG,
		});

		const linked = await getDb()
			.select({ id: attachments.id })
			.from(attachments)
			.where(eq(attachments.documentId, secretId));
		expect(linked).toEqual([]);
	});
});
