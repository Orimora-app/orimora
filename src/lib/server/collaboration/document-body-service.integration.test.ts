import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import * as Y from 'yjs';
import { InfrastructureError, ValidationError } from '#lib/server/errors.ts';
import { eq } from 'drizzle-orm';
import {
	applyBodyCommand,
	appendContent,
	applyContentToYDoc,
	type DocJson,
} from './document-body-service';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { patchDocumentBody } from './document-body-service';
import { listDocumentUpdates, reconstructDocumentAt } from '../services/document-history';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';
import { documents, users, yjsDocuments } from '../db/schema';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';
import { CollabLoadError } from './collab-load';

function p(text: string): DocJson {
	return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...nodes: DocJson[]): DocJson {
	return { type: 'doc', content: nodes };
}

// Solution E: the Body-Command Port runs against a real Hocuspocus server bound
// to the test transaction, so openDirectConnection + dual-flush are exercised
// for real under rollback isolation.
describe('applyBodyCommand (integration, injected tx-bound collab server)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('body-port-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Port', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('should refuse a command on a body it cannot load instead of replacing it', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Unconvertible',
			content: doc(p('real text')),
		});
		const unconvertible = { type: 'doc', content: [{ type: 'node_the_schema_never_had' }] };
		await db
			.update(documents)
			.set({ content: unconvertible })
			.where(eq(documents.id, created.id));

		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		const command = applyBodyCommand(
			db,
			actor,
			created.id,
			(current) => appendContent(current, doc(p('added'))),
			{ server }
		);

		await expect(command).rejects.toBeInstanceOf(CollabLoadError);
		const after = takeFirst(
			await db
				.select({ content: documents.content })
				.from(documents)
				.where(eq(documents.id, created.id))
		);
		expect(after.content).toEqual(unconvertible);
		expect(
			await db.select().from(yjsDocuments).where(eq(yjsDocuments.documentId, created.id))
		).toHaveLength(0);
	});

	it('applies a mutation, persists Yjs state and projects content read-after-write', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Append target',
			content: doc(p('start')),
		});
		const before = takeFirst(
			await db
				.select({ revision: documents.revision })
				.from(documents)
				.where(eq(documents.id, created.id))
		);

		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		const projected = await applyBodyCommand(
			db,
			actor,
			created.id,
			(current) => appendContent(current, doc(p('added'))),
			{ server }
		);

		expect(projected).not.toBeNull();
		// Read-after-write (C6): documents.content is fresh immediately.
		const row = takeFirst(
			await db
				.select({ content: documents.content, revision: documents.revision })
				.from(documents)
				.where(eq(documents.id, created.id))
		);
		const content = row.content as { content: unknown[] };
		expect(content.content).toHaveLength(2);
		expect(row.revision).toBe(before.revision + 1);

		// Dual-flush: the binary Yjs state is persisted synchronously.
		const yjs = await db
			.select({ documentId: yjsDocuments.documentId })
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, created.id));
		expect(yjs).toHaveLength(1);
	});

	it('captures the write in the collaborative-history log (attributed delta)', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'History target',
			content: doc(p('start')),
		});
		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });

		await applyBodyCommand(
			db,
			actor,
			created.id,
			(current) => appendContent(current, doc(p('added via mcp'))),
			{ server, origin: 'mcp', credential: { kind: 'api_key', ref: 'key-of-agent-a' } }
		);

		// The body the document was created with is the baseline, credited to
		// nobody; the external write is its own entry, with the credential that
		// made it, and holds only what it added.
		const log1 = await listDocumentUpdates(db, created.id, teamId);
		expect(log1).toHaveLength(2);
		expect(log1[1]!.origin).toBe('system');
		expect(log1[1]!.authorUserId).toBeNull();
		const baseline = await reconstructDocumentAt(db, created.id, teamId, log1[1]!.seq);
		expect(tiptapJsonToPlainText(baseline!)).toContain('start');
		expect(tiptapJsonToPlainText(baseline!)).not.toContain('added via mcp');
		expect(log1[0]!.origin).toBe('mcp');
		expect(log1[0]!.authorUserId).toBe(userId);
		expect(log1[0]!.actorKind).toBe('api_key');
		expect(log1[0]!.actorRef).toBe('key-of-agent-a');

		// A second write appends an incremental delta on top of the genesis entry.
		await applyBodyCommand(
			db,
			actor,
			created.id,
			(current) => appendContent(current, doc(p('second edit'))),
			{ server, origin: 'rest' }
		);
		const log2 = await listDocumentUpdates(db, created.id, teamId);
		expect(log2).toHaveLength(3);
		expect(log2[0]!.origin).toBe('rest'); // newest first
		// No credential passed: unknown, not guessed.
		expect(log2[0]!.actorKind).toBeNull();

		// Replaying the full log reconstructs BOTH writes; the first cut only the first.
		const latest = await reconstructDocumentAt(db, created.id, teamId);
		expect(tiptapJsonToPlainText(latest!)).toContain('added via mcp');
		expect(tiptapJsonToPlainText(latest!)).toContain('second edit');
		const genesisSeq = log2[1]!.seq;
		const atGenesis = await reconstructDocumentAt(db, created.id, teamId, genesisSeq);
		expect(tiptapJsonToPlainText(atGenesis!)).toContain('added via mcp');
		expect(tiptapJsonToPlainText(atGenesis!)).not.toContain('second edit');
	});

	it('should move no revision and log no history for a command that changes nothing', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'No-op target',
			content: doc(p('unchanged')),
		});
		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		const revisionOf = async () =>
			takeFirst(
				await db
					.select({ revision: documents.revision })
					.from(documents)
					.where(eq(documents.id, created.id))
			).revision;
		const before = await revisionOf();

		const projected = await applyBodyCommand(db, actor, created.id, (current) => current, {
			server,
		});

		expect(projected).not.toBeNull();
		expect(await revisionOf()).toBe(before);
		// The store hook may log the document's genesis state; the port logs nothing.
		const log = await listDocumentUpdates(db, created.id, teamId);
		expect(log.filter((entry) => entry.origin === 'rest')).toHaveLength(0);
	});

	it('returns null for a non-existent document', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const res = await applyBodyCommand(
			db,
			makeTestActor({ userId, teamId, isSystemAdmin: true }),
			'00000000-0000-0000-0000-000000000000',
			(current) => current,
			{ server }
		);
		expect(res).toBeNull();
	});

	it('merges with a concurrent live edit on the same authority (single-writer invariant)', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const schema = getEditorSchema();
		const ypm = await import('y-prosemirror');
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Merge target',
			content: doc(p('base')),
		});

		// Simulate a live editor session holding the document in memory.
		const live = await server.hocuspocus.openDirectConnection(created.id);
		try {
			await live.transact((d) => {
				applyContentToYDoc(d, ypm, schema, (current) =>
					appendContent(current, doc(p('live-edit')))
				);
			});

			// An external (MCP-style) write lands while the session is live.
			await applyBodyCommand(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				created.id,
				(current) => appendContent(current, doc(p('mcp-edit'))),
				{ server }
			);

			// The live in-memory doc must contain BOTH edits (not a clobber).
			let merged = '';
			await live.transact((d) => {
				merged = JSON.stringify(ypm.yDocToProsemirrorJSON(d, 'prosemirror'));
			});
			expect(merged).toContain('live-edit');
			expect(merged).toContain('mcp-edit');
			expect(merged).toContain('base');
		} finally {
			await live.disconnect();
		}
	});

	// MCP-B: the surgical path must go through the CRDT like every other body
	// command — and must not disturb anything outside the anchor.
	it('patches by anchor through the CRDT and leaves other nodes untouched', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Patch target',
			content: {
				type: 'doc',
				content: [
					p('Der alte Satz.'),
					{
						type: 'callout',
						attrs: { variant: 'info' },
						content: [p('Hinweis bleibt')],
					},
					{ type: 'mermaidBlock', attrs: { source: 'flowchart LR\n A-->B' } },
				],
			},
		});

		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		const projected = await patchDocumentBody(
			db,
			actor,
			created.id,
			'Der alte Satz.',
			'Der neue Satz.',
			{ server }
		);
		expect(projected).not.toBeNull();

		const row = takeFirst(
			await db
				.select({ content: documents.content, bodyVersion: documents.bodyVersion })
				.from(documents)
				.where(eq(documents.id, created.id))
		);
		const content = row.content as { content: Array<Record<string, unknown>> };
		// The patched paragraph changed …
		expect(JSON.stringify(content.content[0])).toContain('Der neue Satz.');
		// … and the Markdown-lossy neighbours survived the round-trip-free path.
		expect(content.content[1]?.type).toBe('callout');
		expect(content.content[2]?.type).toBe('mermaidBlock');
		expect(JSON.stringify(content.content[2])).toContain('flowchart LR');
		expect(row.bodyVersion).toBeGreaterThan(0);
	});

	it('refuses a vanished anchor instead of overwriting (conflict detection)', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Anchor conflict',
			content: doc(p('Aktueller Text')),
		});
		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });

		await expect(
			patchDocumentBody(db, actor, created.id, 'Veralteter Text', 'x', { server })
		).rejects.toThrow(/anchor text was not found/i);

		const row = takeFirst(
			await db
				.select({ content: documents.content })
				.from(documents)
				.where(eq(documents.id, created.id))
		);
		expect(JSON.stringify(row.content)).toContain('Aktueller Text');
	});

	afterEach(() => vi.restoreAllMocks());

	it('should undo a command whose commit failed, so no store credits it to anyone', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Failed command',
			content: doc(p('kept')),
		});
		const before = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		// Transaction 1 loads the document, transaction 2 brings its history log
		// level, transaction 3 is the command's commit: that one fails, after the
		// mutation is already in the live document.
		const transaction = db.transaction.bind(db);
		let calls = 0;
		vi.spyOn(db, 'transaction').mockImplementation(((fn: never) => {
			calls += 1;
			if (calls === 3) return Promise.reject(new ValidationError('commit failed'));
			return transaction(fn);
		}) as never);

		await expect(
			applyBodyCommand(db, actor, created.id, (c) => appendContent(c, doc(p('never'))), {
				server,
			})
		).rejects.toBeInstanceOf(ValidationError);

		// Unloaded means every pending store has run.
		await vi.waitFor(() => expect(server.hocuspocus.getDocumentsCount()).toBe(0));
		vi.restoreAllMocks();
		const after = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(calls).toBeGreaterThanOrEqual(3);
		expect(JSON.stringify(after.content)).not.toContain('never');
		expect(after.revision).toBe(before.revision);
	});

	it('should commit editor changes waiting to be stored under their author, not the command actor', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db, { debounce: 60_000 });
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Pending editor change',
			content: doc(p('start')),
		});
		const [editorRow] = await db
			.insert(users)
			.values({ email: `editor-${crypto.randomUUID()}@example.com`, name: 'Ed', teamId })
			.returning();
		const editorId = editorRow!.id;
		const editor = await server.hocuspocus.openDirectConnection(created.id, {
			user: { id: editorId },
		});
		const { prosemirrorJSONToYDoc } = await import('y-prosemirror');
		await editor.transact((d) => {
			const typed = prosemirrorJSONToYDoc(
				getEditorSchema(),
				doc(p('start'), p('typed by Ed')),
				'prosemirror'
			);
			Y.applyUpdate(d, Y.encodeStateAsUpdate(typed));
		});

		await applyBodyCommand(
			db,
			makeTestActor({ userId, teamId, isSystemAdmin: true }),
			created.id,
			(c) => appendContent(c, doc(p('appended via MCP'))),
			{ server, origin: 'mcp' }
		);
		await editor.disconnect();

		const log = await listDocumentUpdates(db, created.id, teamId);
		expect(log.some((entry) => entry.authorUserId === editorId)).toBe(true);
		expect(log.find((entry) => entry.origin === 'mcp')?.authorUserId).toBe(userId);
	});

	it('should leave editor typing that arrives during the command to its author', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db, { debounce: 60_000 });
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Typing during command',
			content: doc(p('start')),
		});
		const [editorRow] = await db
			.insert(users)
			.values({ email: `editor-${crypto.randomUUID()}@example.com`, name: 'Ed', teamId })
			.returning();
		const editorId = editorRow!.id;
		const editor = await server.hocuspocus.openDirectConnection(created.id, {
			user: { id: editorId },
		});
		const typeAsEd = () =>
			editor.transact((d) => {
				const fragment = d.getXmlFragment('prosemirror');
				const paragraph = new Y.XmlElement('paragraph');
				paragraph.insert(0, [new Y.XmlText('typed by Ed')]);
				fragment.insert(fragment.length, [paragraph]);
			});

		const projected = await applyBodyCommand(
			db,
			makeTestActor({ userId, teamId, isSystemAdmin: true }),
			created.id,
			(current) => {
				// Ed's keystroke arrives while the command waits on the database.
				setTimeout(() => void typeAsEd(), 0);
				return appendContent(current, doc(p('appended via MCP')));
			},
			{ server, origin: 'mcp' }
		);
		await editor.disconnect();

		// The command committed its own change, not Ed's ...
		expect(projected?.text).toContain('appended via MCP');
		expect(projected?.text).not.toContain('typed by Ed');
		// ... which was stored afterwards, credited to Ed.
		const after = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(after.text).toContain('typed by Ed');
		expect(after.lastModifiedById).toBe(editorId);
		const log = await listDocumentUpdates(db, created.id, teamId);
		expect(log.find((entry) => entry.origin === 'mcp')?.authorUserId).toBe(userId);
		expect(log.some((entry) => entry.authorUserId === editorId)).toBe(true);
	});

	it('should fail as a server error, not invalid input, when the body cannot be stored', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Projection fails',
			content: doc(p('kept')),
		});

		const failure = await applyBodyCommand(
			db,
			makeTestActor({ userId, teamId, isSystemAdmin: true }),
			created.id,
			// Postgres refuses NUL in text and jsonb: the projection write fails.
			(current) => appendContent(current, doc(p('a\u0000b'))),
			{ server }
		).catch((err: unknown) => err);

		expect(failure).toBeInstanceOf(InfrastructureError);
		const after = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(after.text).toBe('kept');
	});

	it('should undo a command whose document went to the trash before its commit', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db);
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Trashed meanwhile',
			content: doc(p('kept')),
		});
		const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		// An open editor keeps the document loaded after the command is done.
		const editor = await server.hocuspocus.openDirectConnection(created.id, {});
		// Trash the document right after the mutation, before the commit takes
		// the row lock: the commit then finds it gone.
		const projected = await applyBodyCommand(
			db,
			actor,
			created.id,
			(current) => {
				// Drizzle queries run when awaited; `then` starts this one now, ahead of
				// the commit's queries on the same connection.
				db.update(documents)
					.set({ deletedAt: new Date() })
					.where(eq(documents.id, created.id))
					.then(() => {});
				return appendContent(current, doc(p('rejected')));
			},
			{ server }
		);

		expect(projected).toBeNull();
		const text = JSON.stringify(editor.document!.getXmlFragment('prosemirror').toJSON());
		await editor.disconnect();
		expect(text).toContain('kept');
		expect(text).not.toContain('rejected');
	});
});
