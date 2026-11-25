import { describe, it, expect, beforeAll } from 'vitest';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../tests/helpers/mock-api-event';
import { createApiKey } from '#lib/server/services/api-keys.ts';
import { createDocument, togglePublish } from '#lib/server/services/documents.ts';
import { collections } from '#lib/server/db/schema/index.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import { GET as getCollections } from './collections/+server';
import { GET as getDocuments, POST as postDocuments } from './documents/+server';
import {
	GET as getDocument,
	PATCH as patchDocument,
	DELETE as deleteDocument,
} from './documents/[id]/+server';
import { POST as postCollections } from './collections/+server';
import { GET as getTags, POST as postTags } from './tags/+server';
import { POST as postRestore } from './documents/[id]/restore/+server';

function isUnauthorized(err: unknown): boolean {
	return (
		err !== null &&
		typeof err === 'object' &&
		'status' in err &&
		(err as { status: number }).status === 401
	);
}

describe('REST /api/v1 (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let userRow: User;
	let token: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('v1-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		userRow = user;
		const key = await createApiKey(db, userId, teamId, 'v1 test');
		token = key.token;

		const col = takeFirst(
			await db
				.insert(collections)
				.values({
					name: 'V1 Test Collection',
					teamId,
					createdById: userId,
				})
				.returning(),
			'v1-api:collection'
		);
		collectionId = col.id;
	});

	it('GET /api/v1/collections returns data array', async () => {
		const db = getDb();
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/collections',
			authBearer: token,
		});

		const res = await getCollections(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: Array<{ id: string }> };
		expect(Array.isArray(body.data)).toBe(true);
		expect(body.data.some((c) => c.id === collectionId)).toBe(true);
	});

	it('rejects unauthenticated GET /api/v1/collections', async () => {
		const db = getDb();
		const event = await createApiRequestEventAsync({
			db,
			user: null,
			method: 'GET',
			path: '/api/v1/collections',
		});

		try {
			await getCollections(event);
			expect.fail('expected throw');
		} catch (e) {
			expect(isUnauthorized(e)).toBe(true);
		}
	});

	it('GET /api/v1/documents/:id returns 404 for unknown id', async () => {
		const db = getDb();
		const unknownId = '00000000-0000-4000-8000-000000000001';
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${unknownId}`,
			params: { id: unknownId },
			authBearer: token,
		});
		const res = await getDocument(event);
		expect(res.status).toBe(404);
		const body = (await res.json()) as { error: string };
		expect(body.error).toContain('not found');
	});

	it('POST /api/v1/documents returns 400 for invalid collectionId', async () => {
		const db = getDb();
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: {
				title: 'Bad',
				collectionId: 'not-a-uuid',
				text: '',
			},
		});
		const res = await postDocuments(event);
		expect(res.status).toBe(400);
	});

	it('POST /api/v1/collections returns 400 for empty name', async () => {
		const db = getDb();
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/collections',
			authBearer: token,
			body: { name: '' },
		});
		const res = await postCollections(event);
		expect(res.status).toBe(400);
	});

	it('DELETE /api/v1/documents/:id returns 404 for unknown id', async () => {
		const db = getDb();
		const unknownId = '00000000-0000-4000-8000-000000000002';
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'DELETE',
			path: `/api/v1/documents/${unknownId}`,
			params: { id: unknownId },
			authBearer: token,
		});
		const res = await deleteDocument(event);
		expect(res.status).toBe(404);
	});

	it('GET /api/v1/documents filters by collectionId', async () => {
		const db = getDb();
		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: { collectionId, limit: '10', offset: '0' },
			authBearer: token,
		});

		const res = await getDocuments(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: unknown[]; total: number };
		expect(Array.isArray(body.data)).toBe(true);
		expect(typeof body.total).toBe('number');
	});

	it('GET /api/v1/documents total is full match count, not page size', async () => {
		const db = getDb();
		const d1 = await createDocument(db, {
			title: 'V1 total A',
			teamId,
			createdById: userId,
			collectionId,
		});
		const d2 = await createDocument(db, {
			title: 'V1 total B',
			teamId,
			createdById: userId,
			collectionId,
		});
		const ownerActor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		await togglePublish(db, ownerActor, d1.id);
		await togglePublish(db, ownerActor, d2.id);
		await createDocument(db, {
			title: 'V1 total draft',
			teamId,
			createdById: userId,
			collectionId,
		});

		const event = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: {
				collectionId,
				status: 'published',
				limit: '1',
				offset: '0',
			},
			authBearer: token,
		});
		const res = await getDocuments(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: unknown[]; total: number };
		expect(body.data).toHaveLength(1);
		expect(body.total).toBe(2);
	});

	it('POST/PATCH/GET/DELETE document lifecycle', async () => {
		const db = getDb();
		const postEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: {
				title: 'V1 API Test Doc',
				collectionId,
				content: {
					type: 'doc',
					content: [
						{
							type: 'paragraph',
							content: [{ type: 'text', text: 'Hello from v1 test' }],
						},
					],
				},
				text: '',
				publish: true,
			},
		});

		const res = await postDocuments(postEv);
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			data: { id: string; title: string; publishedAt: string | null };
		};
		expect(body.data.title).toBe('V1 API Test Doc');
		expect(body.data.publishedAt).not.toBeNull();

		const docId = body.data.id;

		const getEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${docId}`,
			params: { id: docId },
			authBearer: token,
		});
		const getRes = await getDocument(getEv);
		expect(getRes.status).toBe(200);

		const patchEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'PATCH',
			path: `/api/v1/documents/${docId}`,
			params: { id: docId },
			authBearer: token,
			body: { title: 'Renamed via v1' },
		});
		const patchRes = await patchDocument(patchEv);
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as { data: { title: string } };
		expect(patched.data.title).toBe('Renamed via v1');

		const delEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'DELETE',
			path: `/api/v1/documents/${docId}`,
			params: { id: docId },
			authBearer: token,
		});
		const delRes = await deleteDocument(delEv);
		expect(delRes.status).toBe(200);

		const goneEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${docId}`,
			params: { id: docId },
			authBearer: token,
		});
		const goneRes = await getDocument(goneEv);
		expect(goneRes.status).toBe(404);
	});

	it('POST /api/v1/tags creates a tag and GET /api/v1/tags lists it', async () => {
		const db = getDb();
		const createEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/tags',
			authBearer: token,
			body: { name: 'v1tag-alpha', color: '#ff0000' },
		});
		const createRes = await postTags(createEv);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as { data: { id: string; name: string } };
		expect(created.data.name).toBe('v1tag-alpha');

		const listEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/tags',
			authBearer: token,
		});
		const listRes = await getTags(listEv);
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as { data: Array<{ name: string }> };
		expect(list.data.some((t) => t.name === 'v1tag-alpha')).toBe(true);
	});

	it('GET /api/v1/documents?tag= filters documents by tag', async () => {
		const db = getDb();
		const docEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: { title: 'Tagged', collectionId, text: 'x', tags: ['v1tag-filter'] },
		});
		const docRes = await postDocuments(docEv);
		expect(docRes.status).toBe(201);
		const doc = (await docRes.json()) as { data: { id: string } };

		const hitEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			authBearer: token,
			searchParams: { tag: 'v1tag-filter' },
		});
		const hit = (await (await getDocuments(hitEv)).json()) as { data: Array<{ id: string }> };
		expect(hit.data.some((d) => d.id === doc.data.id)).toBe(true);

		const missEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			authBearer: token,
			searchParams: { tag: 'no-such-tag-xyz' },
		});
		const miss = (await (await getDocuments(missEv)).json()) as { data: Array<{ id: string }> };
		expect(miss.data.some((d) => d.id === doc.data.id)).toBe(false);
	});

	it('GET /api/v1/documents?tag=a&tag=b filters with AND (all tags required)', async () => {
		const db = getDb();
		// One doc with both tags, one with only the first.
		const bothEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: { title: 'Both', collectionId, text: 'x', tags: ['v1-and-a', 'v1-and-b'] },
		});
		const both = (await (await postDocuments(bothEv)).json()) as { data: { id: string } };

		const oneEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: { title: 'OnlyA', collectionId, text: 'x', tags: ['v1-and-a'] },
		});
		const onlyA = (await (await postDocuments(oneEv)).json()) as { data: { id: string } };

		// Repeated `?tag=` → AND: only the doc carrying both tags matches.
		const andEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			authBearer: token,
			searchParams: { tag: ['v1-and-a', 'v1-and-b'] },
		});
		const and = (await (await getDocuments(andEv)).json()) as { data: Array<{ id: string }> };
		expect(and.data.some((d) => d.id === both.data.id)).toBe(true);
		expect(and.data.some((d) => d.id === onlyA.data.id)).toBe(false);
	});

	it('POST /api/v1/documents/:id/restore restores a trashed document', async () => {
		const db = getDb();
		const docEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: '/api/v1/documents',
			authBearer: token,
			body: { title: 'ToTrash', collectionId, text: 'x' },
		});
		const doc = (await (await postDocuments(docEv)).json()) as { data: { id: string } };
		const id = doc.data.id;

		const delEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'DELETE',
			path: `/api/v1/documents/${id}`,
			params: { id },
			authBearer: token,
		});
		expect((await deleteDocument(delEv)).status).toBe(200);

		const trashEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			authBearer: token,
			searchParams: { deleted: 'true' },
		});
		const trash = (await (await getDocuments(trashEv)).json()) as {
			data: Array<{ id: string }>;
		};
		expect(trash.data.some((d) => d.id === id)).toBe(true);

		const restoreEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'POST',
			path: `/api/v1/documents/${id}/restore`,
			params: { id },
			authBearer: token,
		});
		const restoreRes = await postRestore(restoreEv);
		expect(restoreRes.status).toBe(200);
		const restored = (await restoreRes.json()) as { data: { status: string } };
		expect(restored.data.status).toBe('restored');

		const getEv = await createApiRequestEventAsync({
			db,
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${id}`,
			params: { id },
			authBearer: token,
		});
		expect((await getDocument(getEv)).status).toBe(200);
	});

	// The Obsidian push writes Markdown through this route on every sync. Our
	// Markdown dialect is narrower than the editor schema, so an unguarded
	// replace silently destroyed callouts/formulas/comments (same damage the
	// MCP tools were fixed for).
	describe('PATCH text: Markdown fidelity guard', () => {
		async function createDocWithLossyContent(db: ReturnType<typeof getDb>): Promise<string> {
			const ev = await createApiRequestEventAsync({
				db,
				user: userRow,
				method: 'POST',
				path: '/api/v1/documents',
				authBearer: token,
				body: {
					title: 'Guarded doc',
					collectionId,
					content: {
						type: 'doc',
						content: [
							{ type: 'paragraph', content: [{ type: 'text', text: 'Text' }] },
							{
								type: 'paragraph',
								content: [
									{
										type: 'text',
										text: 'kommentierte Stelle',
										marks: [
											{ type: 'commentMark', attrs: { commentId: 'c-1' } },
										],
									},
								],
							},
						],
					},
					publish: false,
				},
			});
			const res = await postDocuments(ev);
			const body = (await res.json()) as { data: { id: string } };
			return body.data.id;
		}

		async function patchBody(
			db: ReturnType<typeof getDb>,
			id: string,
			payload: Record<string, unknown>
		) {
			const ev = await createApiRequestEventAsync({
				db,
				user: userRow,
				method: 'PATCH',
				path: `/api/v1/documents/${id}`,
				params: { id },
				authBearer: token,
				body: payload,
			});
			return patchDocument(ev);
		}

		it('refuses a Markdown replace that would destroy content', async () => {
			const db = getDb();
			const id = await createDocWithLossyContent(db);

			const res = await patchBody(db, id, { text: '# Alles neu' });
			expect(res.status).toBe(409);
			const body = (await res.json()) as { code: string; unsupportedInMarkdown: string[] };
			expect(body.code).toBe('LOSSY_MARKDOWN_REPLACE');
			expect(body.unsupportedInMarkdown).toContain('commentMark');

			// Document untouched.
			const getEv = await createApiRequestEventAsync({
				db,
				user: userRow,
				method: 'GET',
				path: `/api/v1/documents/${id}`,
				params: { id },
				authBearer: token,
			});
			const after = (await (await getDocument(getEv)).json()) as {
				data: { content: unknown };
			};
			expect(JSON.stringify(after.data.content)).toContain('commentMark');
		});

		// NOTE: the "force / content passes" cases cannot run here — an actual body
		// write goes through the Body-Command Port, which needs a live Hocuspocus
		// authority this suite does not provide (that is why the lifecycle test
		// above only patches metadata). The guard CONDITION itself is unit-tested
		// in utils/markdown-fidelity.test.ts, and the equivalent force path is
		// covered end-to-end for the MCP tools in mcp/mcp-write-guards.test.ts.
	});
});
