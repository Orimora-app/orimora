/**
 * Folder-share service (internal/backlog/design-folder-share.md). Compliance-critical:
 * it mints credentials and gates on two-level auth, so the locked-down key
 * shape + the ACL denial paths are explicitly tested.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';

import { createFolderShare, listFolderShares, revokeFolderShare } from './folder-connections';
import { validateApiKey } from './api-keys';
import { createCollection } from './collections';
import { AccessDeniedError } from './access-control';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../tests/helpers/db';
import { apiKeys, apiKeyCollectionScopes, folderConnections } from '$lib/server/db/schema';
import type { ServiceActor } from './access-control';

describe('Folder shares (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('fshare-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		// Created by `userId` → that user is the collection owner (admin via bypass).
		const col = await createCollection(db, { name: 'Docs', teamId, createdById: userId });
		collectionId = col.id;
	});

	/** Owner of the collection + collection.share → passes both auth levels. */
	function manager(): ServiceActor {
		return makeTestActor({ userId, teamId, capabilities: ['collection.share'] });
	}

	it('mints a locked-down read key (restricted, read, published-only) scoped to the collection', async () => {
		const db = getDb();
		const share = await createFolderShare(db, manager(), {
			collectionId,
			serviceType: 'cms',
		});

		expect(share.token).toMatch(/^kb_[0-9a-f]{64}$/);
		expect(share.serviceType).toBe('cms');

		// The backing key is hard-locked. (Pull shares always have an api_key_id;
		// the column is nullable only for git_mirror push connections.)
		const [conn] = await db
			.select({ apiKeyId: folderConnections.apiKeyId })
			.from(folderConnections)
			.where(eq(folderConnections.id, share.id));
		const apiKeyId = conn!.apiKeyId;
		expect(apiKeyId).not.toBeNull();
		const [key] = await db
			.select({
				scopes: apiKeys.scopes,
				restrictedMode: apiKeys.restrictedMode,
				publishedOnly: apiKeys.publishedOnly,
			})
			.from(apiKeys)
			.where(eq(apiKeys.id, apiKeyId!));
		expect(key!.scopes).toEqual(['read']);
		expect(key!.restrictedMode).toBe(true);
		expect(key!.publishedOnly).toBe(true);

		// Scoped to exactly this collection, read access.
		const scopes = await db
			.select({
				collectionId: apiKeyCollectionScopes.collectionId,
				access: apiKeyCollectionScopes.access,
			})
			.from(apiKeyCollectionScopes)
			.where(eq(apiKeyCollectionScopes.apiKeyId, apiKeyId!));
		expect(scopes).toEqual([{ collectionId, access: 'read' }]);
	});

	it('lists shares of the collection without exposing the token', async () => {
		const db = getDb();
		await createFolderShare(db, manager(), { collectionId, serviceType: 'static_site' });
		const shares = await listFolderShares(db, manager(), collectionId);
		expect(shares.length).toBeGreaterThanOrEqual(1);
		for (const s of shares) {
			expect(s).not.toHaveProperty('token');
			expect(s.keyPrefix).toMatch(/^kb_/);
		}
	});

	it('revoke kills the credential and removes the connection', async () => {
		const db = getDb();
		const share = await createFolderShare(db, manager(), { collectionId, serviceType: 'cms' });
		expect(await validateApiKey(db, share.token)).not.toBeNull();

		await revokeFolderShare(db, manager(), share.id);

		expect(await validateApiKey(db, share.token)).toBeNull();
		const remaining = await db
			.select({ id: folderConnections.id })
			.from(folderConnections)
			.where(eq(folderConnections.id, share.id));
		expect(remaining).toHaveLength(0);
	});

	it('rejects creation without the collection.share capability (NO_CAPABILITY)', async () => {
		const db = getDb();
		const noCap = makeTestActor({ userId, teamId, capabilities: [] });
		await expect(
			createFolderShare(db, noCap, { collectionId, serviceType: 'cms' })
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('rejects creation by a non-owner without collection admin (NO_PERMISSION / NOT_FOUND)', async () => {
		const db = getDb();
		// Different user in the same team, holds the capability but does not own /
		// manage the collection → second auth level (resource admin) denies.
		const stranger = makeTestActor({
			userId: '00000000-0000-0000-0000-0000000000ff',
			teamId,
			capabilities: ['collection.share'],
		});
		await expect(
			createFolderShare(db, stranger, { collectionId, serviceType: 'cms' })
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('rejects an unknown service type', async () => {
		const db = getDb();
		await expect(
			createFolderShare(db, manager(), { collectionId, serviceType: 'ghost' })
		).rejects.toThrow(/service type/i);
	});
});
