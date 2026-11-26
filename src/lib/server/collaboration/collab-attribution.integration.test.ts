/**
 * Who a collaborative change is credited to, through real WebSocket
 * connections (design v3, §12 P5): the author comes from the context of the
 * connection that sent the update, not from whoever stored last, and a tab
 * that only watches gets nothing.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { documents, pointEvents, users } from '#lib/server/db/schema/index.ts';
import { seedBadges } from '#lib/server/gamification/gamification-config.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { makeTestCollabServer } from '../../../tests/helpers/collab';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('collaborative attribution over WebSockets (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let typistId: string;
	let watcherId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('collab-attribution-' + Date.now(), db);
		teamId = seeded.team.id;
		typistId = seeded.user.id;
		await seedBadges(db);
		const [watcher] = await db
			.insert(users)
			.values({ email: `watcher-${Date.now()}@example.com`, name: 'Watcher', teamId })
			.returning();
		watcherId = watcher!.id;
	}, 30_000);

	/** A browser tab: a provider over a real socket, signed in as `userId`. */
	async function tab(url: string, documentId: string, userId: string) {
		const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket });
		const provider = new HocuspocusProvider({
			websocketProvider: socket,
			name: documentId,
			document: new Y.Doc(),
			token: userId,
		});
		// With its own socket passed in, the provider does not attach itself.
		const synced = new Promise<void>((resolve) => provider.on('synced', () => resolve()));
		provider.attach();
		await synced;
		return {
			doc: provider.document,
			async close() {
				provider.destroy();
				socket.destroy();
			},
		};
	}

	async function pointsOf(userId: string, documentId: string) {
		return getDb()
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(and(eq(pointEvents.userId, userId), eq(pointEvents.entityId, documentId)));
	}

	it('should credit the tab that typed, not the one that only watched', async () => {
		const db = getDb();
		const server = makeTestCollabServer(db, {
			debounce: 60_000,
			authenticate: (token) => ({ user: { id: token } }),
		});
		await server.listen();
		const url = `ws://127.0.0.1:${server.address.port}`;
		const created = await createDocument(db, {
			teamId,
			createdById: watcherId,
			title: 'Attribution',
			content: { type: 'doc', content: [para('start')] },
		});

		try {
			const watcher = await tab(url, created.id, watcherId);
			const typist = await tab(url, created.id, typistId);
			const typed = new Promise<void>((resolve) => watcher.doc.on('update', () => resolve()));
			typist.doc.transact(() => {
				const fragment = typist.doc.getXmlFragment('prosemirror');
				const paragraph = new Y.XmlElement('paragraph');
				paragraph.insert(0, [new Y.XmlText('typed over the socket')]);
				fragment.insert(fragment.length, [paragraph]);
			});
			await typed;

			// Closing the last tab stores the document (Hocuspocus flushes on unload).
			await typist.close();
			await watcher.close();
			await server.hocuspocus.flushPendingStores();
			await new Promise((r) => setTimeout(r, 200));
		} finally {
			await server.destroy();
		}

		const after = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(after.text).toContain('typed over the socket');
		expect(after.lastModifiedById).toBe(typistId);
		expect(await pointsOf(typistId, created.id)).not.toHaveLength(0);
		expect(await pointsOf(watcherId, created.id)).toHaveLength(0);
	});
});
