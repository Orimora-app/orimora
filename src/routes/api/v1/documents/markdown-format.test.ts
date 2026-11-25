/**
 * Folder-pull (Phase 2): the offset-paginated list of GET /api/v1/documents must
 * become directly SSG-consumable when ?format=markdown is requested — each doc
 * gains a `markdownText` body and a derived `slug`. The fields are additive:
 * a default (JSON) request must NOT carry them, so existing consumers are
 * unaffected.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../../tests/helpers/mock-api-event';
import { createDocument, togglePublish } from '#lib/server/services/documents.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createFolderShare } from '#lib/server/services/folder-connections.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import { GET as getDocuments } from './+server';

describe('Folder-pull — ?format=markdown on the document list (Phase 2)', () => {
	const { getDb } = useTestTransaction();
	let userRow: User;
	let collectionId: string;
	let publishedId: string;
	let shareToken: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('md-' + Date.now(), db);
		userRow = user;
		const actor = makeTestActor({
			userId: user.id,
			teamId: team.id,
			capabilities: ['collection.share', 'document.create'],
		});

		const col = await createCollection(db, {
			name: 'Docs',
			teamId: team.id,
			createdById: user.id,
		});
		collectionId = col.id;

		const pub = await createDocument(db, {
			title: 'Hello World',
			teamId: team.id,
			createdById: user.id,
			collectionId,
		});
		publishedId = pub.id;
		await togglePublish(db, actor, publishedId);

		const share = await createFolderShare(db, actor, {
			collectionId,
			serviceType: 'static_site',
		});
		shareToken = share.token;
	});

	it('adds markdownText + a derived slug per document when format=markdown', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: { collectionId, format: 'markdown', limit: '50' },
			authBearer: shareToken,
		});
		const res = await getDocuments(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: Array<{ id: string; slug?: string; markdownText?: string }>;
		};
		const doc = body.data.find((d) => d.id === publishedId);
		expect(doc).toBeDefined();
		expect(doc!.slug).toBe('hello-world');
		expect(typeof doc!.markdownText).toBe('string');
	});

	it('omits markdownText + slug in the default (JSON) list', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: { collectionId, limit: '50' },
			authBearer: shareToken,
		});
		const res = await getDocuments(event);
		const body = (await res.json()) as {
			data: Array<{ id: string; slug?: string; markdownText?: string }>;
		};
		const doc = body.data.find((d) => d.id === publishedId);
		expect(doc).toBeDefined();
		expect(doc!).not.toHaveProperty('slug');
		expect(doc!).not.toHaveProperty('markdownText');
	});
});
