import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	createInProcessBodyService,
	createGuardedLegacyBodyService,
	createRemoteBodyService,
} from './body-service';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents, yjsDocuments } from '../db/schema';
import type { DocJson } from '../collaboration/document-body-service';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';

const FAKE_STATE = Buffer.from([0]);

function p(text: string): DocJson {
	return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...nodes: DocJson[]): DocJson {
	return { type: 'doc', content: nodes };
}
function nodeCount(content: unknown): number {
	const c = (content as { content?: unknown[] }).content;
	return Array.isArray(c) ? c.length : 0;
}

describe('McpBodyService', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('mcp-body-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Body', teamId, createdById: userId });
		collectionId = col.id;
	});

	function actor() {
		return makeTestActor({ userId, teamId, isSystemAdmin: true });
	}
	async function makeDocWith(content: DocJson): Promise<string> {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Body doc',
			content,
		});
		return created.id;
	}

	describe('in-process (Port-backed)', () => {
		it('appends through the CRDT and reports ok', async () => {
			const db = getDb();
			const svc = createInProcessBodyService(db, { server: makeTestCollabServer(db) });
			const id = await makeDocWith(doc(p('one')));

			expect(await svc.append(actor(), id, 'two')).toEqual({ status: 'ok' });

			const row = takeFirst(
				await db
					.select({ content: documents.content })
					.from(documents)
					.where(eq(documents.id, id))
			);
			expect(nodeCount(row.content)).toBe(2);
		});

		it('returns not_found for a missing document', async () => {
			const db = getDb();
			const svc = createInProcessBodyService(db, { server: makeTestCollabServer(db) });
			expect(
				await svc.replace(actor(), '00000000-0000-0000-0000-000000000000', doc(p('x')))
			).toEqual({ status: 'not_found' });
		});

		it('returns heading_not_found when no heading matches', async () => {
			const db = getDb();
			const svc = createInProcessBodyService(db, { server: makeTestCollabServer(db) });
			const id = await makeDocWith(doc(p('body')));
			expect(await svc.insertAfterHeading(actor(), id, 'Nope', 'x')).toEqual({
				status: 'heading_not_found',
			});
		});
	});

	describe('guarded legacy (stdio)', () => {
		it('appends via the legacy path on a non-collaborative doc', async () => {
			const db = getDb();
			const svc = createGuardedLegacyBodyService(db);
			const id = await makeDocWith(doc(p('alpha')));

			expect(await svc.append(actor(), id, 'beta')).toEqual({ status: 'ok' });

			const row = takeFirst(
				await db
					.select({ content: documents.content })
					.from(documents)
					.where(eq(documents.id, id))
			);
			expect(nodeCount(row.content)).toBe(2);
		});

		it('refuses a write on a collaborative doc and leaves content untouched', async () => {
			const db = getDb();
			const svc = createGuardedLegacyBodyService(db);
			const id = await makeDocWith(doc(p('keep')));
			await db.insert(yjsDocuments).values({ documentId: id, state: FAKE_STATE });
			const before = takeFirst(
				await db
					.select({ content: documents.content })
					.from(documents)
					.where(eq(documents.id, id))
			);

			expect(await svc.append(actor(), id, 'nope')).toEqual({ status: 'collaborative' });

			const after = takeFirst(
				await db
					.select({ content: documents.content })
					.from(documents)
					.where(eq(documents.id, id))
			);
			expect(after.content).toEqual(before.content);
		});

		it('returns heading_not_found when no heading matches', async () => {
			const db = getDb();
			const svc = createGuardedLegacyBodyService(db);
			const id = await makeDocWith(doc(p('no headings here')));
			expect(await svc.insertAfterHeading(actor(), id, 'Missing', 'x')).toEqual({
				status: 'heading_not_found',
			});
		});
	});
});

// B2: the stdio transport forwards body commands to the app's internal RPC
// endpoint. The actor is ignored (the endpoint re-authorizes from the key).
describe('createRemoteBodyService (stdio → internal RPC)', () => {
	const remoteActor = makeTestActor({ userId: 'u', teamId: 't', isSystemAdmin: true });

	afterEach(() => vi.unstubAllGlobals());

	it('POSTs the command to the endpoint and maps a 200 status to an outcome', async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				calls.push({ url, init });
				return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
			})
		);
		const svc = createRemoteBodyService({ apiUrl: 'http://app/', apiKey: 'kb_secret' });

		expect(await svc.append(remoteActor, 'doc-1', 'hello')).toEqual({ status: 'ok' });
		expect(calls).toHaveLength(1);
		const first = calls[0]!;
		expect(first.url).toBe('http://app/api/internal/body-command');
		expect(JSON.parse(first.init.body as string)).toEqual({
			op: 'append',
			documentId: 'doc-1',
			markdown: 'hello',
		});
		expect((first.init.headers as Record<string, string>).authorization).toBe(
			'Bearer kb_secret'
		);
	});

	it('passes domain outcomes through (collaborative)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ status: 'collaborative' }), { status: 200 })
			)
		);
		const svc = createRemoteBodyService({ apiUrl: 'http://app', apiKey: 'kb_x' });
		expect(await svc.replace(remoteActor, 'd', { type: 'doc' })).toEqual({
			status: 'collaborative',
		});
	});

	it('throws on a non-2xx response (auth/transport failure)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('forbidden', { status: 403 }))
		);
		const svc = createRemoteBodyService({ apiUrl: 'http://app', apiKey: 'kb_x' });
		await expect(svc.replace(remoteActor, 'd', { type: 'doc' })).rejects.toThrow(/403/);
	});
});
