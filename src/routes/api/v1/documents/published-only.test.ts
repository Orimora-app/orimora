/**
 * Folder-share Threat T1: a published_only key (minted by a folder share) must
 * expose ONLY published documents on the v1 read endpoints — a consumer cannot
 * pull drafts by passing status=draft or by fetching a draft id directly.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../../tests/helpers/mock-api-event';
import { createDocument, togglePublish } from '#lib/server/services/documents.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createFolderShare } from '#lib/server/services/folder-connections.ts';
import type { User } from '#lib/server/db/schema/index.ts';
import { GET as getDocuments } from './+server';
import { GET as getDocument } from './[id]/+server';

describe('Folder share — published_only enforcement (T1)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userRow: User;
	let collectionId: string;
	let publishedId: string;
	let draftId: string;
	let shareToken: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('t1-' + Date.now(), db);
		teamId = team.id;
		userRow = user;
		const actor = makeTestActor({
			userId: user.id,
			teamId,
			capabilities: ['collection.share', 'document.create'],
		});

		const col = await createCollection(db, { name: 'Docs', teamId, createdById: user.id });
		collectionId = col.id;

		const pub = await createDocument(db, {
			title: 'Published',
			teamId,
			createdById: user.id,
			collectionId,
		});
		publishedId = pub.id;
		await togglePublish(db, actor, publishedId); // → publishedAt set

		const draft = await createDocument(db, {
			title: 'Draft',
			teamId,
			createdById: user.id,
			collectionId,
		});
		draftId = draft.id;

		const share = await createFolderShare(db, actor, {
			collectionId,
			serviceType: 'static_site',
		});
		shareToken = share.token;
	});

	it('list ignores status=draft and never returns the draft', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: { collectionId, status: 'draft', limit: '50' },
			authBearer: shareToken,
		});
		const res = await getDocuments(event);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: Array<{ id: string }> };
		const ids = body.data.map((d) => d.id);
		expect(ids).toContain(publishedId);
		expect(ids).not.toContain(draftId);
	});

	it('list without a status param still returns only the published doc', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: '/api/v1/documents',
			searchParams: { collectionId, limit: '50' },
			authBearer: shareToken,
		});
		const res = await getDocuments(event);
		const body = (await res.json()) as { data: Array<{ id: string }> };
		const ids = body.data.map((d) => d.id);
		expect(ids).toContain(publishedId);
		expect(ids).not.toContain(draftId);
	});

	it('fetching a draft by id returns 404 (no existence leak)', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${draftId}`,
			params: { id: draftId },
			authBearer: shareToken,
		});
		const res = await getDocument(event);
		expect(res.status).toBe(404);
	});

	it('fetching the published doc by id succeeds', async () => {
		const event = await createApiRequestEventAsync({
			db: getDb(),
			user: userRow,
			method: 'GET',
			path: `/api/v1/documents/${publishedId}`,
			params: { id: publishedId },
			authBearer: shareToken,
		});
		const res = await getDocument(event);
		expect(res.status).toBe(200);
	});
});
