/**
 * Folder-share API routes (folderShares.create / .list / .revoke). These are thin
 * handlers over the folder-connections service; the service owns the two-level
 * authorization and is tested exhaustively in
 * `services/folder-connections.test.ts`. Here we verify the route wiring:
 * Zod validation → service call → response shape → AccessDenied → HTTP status.
 */
import { describe, it, expect, beforeAll } from 'vitest';

import { POST as createRoute } from './folderShares.create/+server';
import { POST as listRoute } from './folderShares.list/+server';
import { POST as revokeRoute } from './folderShares.revoke/+server';
import { createCollection } from '#lib/server/services/collections.ts';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import type { User } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

describe('Folder-share API routes (Integration)', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('fshare-routes-' + Date.now(), db);
		// Owner of the collection but NOT a system admin → exercises the real
		// two-level auth instead of the system-admin bypass.
		user = { ...seeded.user, isSystemAdmin: false };
		const col = await createCollection(db, {
			name: 'Docs',
			teamId: seeded.team.id,
			createdById: user.id,
		});
		collectionId = col.id;
	});

	function event(opts: { db: DbOrTx; path: string; body: unknown; capabilities?: Capability[] }) {
		return createApiRequestEvent({
			db: opts.db,
			user,
			method: 'POST',
			path: opts.path,
			body: opts.body,
			capabilities: new Set(opts.capabilities ?? ['collection.share']),
		});
	}

	it('creates a folder share and returns the token once (201)', async () => {
		const db = getDb();
		const res = await createRoute(
			event({ db, path: '/folderShares.create', body: { collectionId, serviceType: 'cms' } })
		);
		expect(res.status).toBe(201);
		const json = await res.json();
		expect(json.ok).toBe(true);
		expect(json.data.token).toMatch(/^kb_[0-9a-f]{64}$/);
		expect(json.data.serviceType).toBe('cms');
	});

	it('lists shares without exposing the token (200)', async () => {
		const db = getDb();
		await createRoute(
			event({
				db,
				path: '/folderShares.create',
				body: { collectionId, serviceType: 'static_site' },
			})
		);
		const res = await listRoute(
			event({ db, path: '/folderShares.list', body: { collectionId } })
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.ok).toBe(true);
		expect(json.data.shares.length).toBeGreaterThanOrEqual(1);
		for (const s of json.data.shares) {
			expect(s).not.toHaveProperty('token');
		}
	});

	it('revokes a share (200)', async () => {
		const db = getDb();
		const created = await (
			await createRoute(
				event({
					db,
					path: '/folderShares.create',
					body: { collectionId, serviceType: 'cms' },
				})
			)
		).json();
		const res = await revokeRoute(
			event({ db, path: '/folderShares.revoke', body: { id: created.data.id } })
		);
		expect(res.status).toBe(200);
		expect((await res.json()).ok).toBe(true);
	});

	it('rejects invalid input with 400 (bad serviceType)', async () => {
		const db = getDb();
		const res = await createRoute(
			event({
				db,
				path: '/folderShares.create',
				body: { collectionId, serviceType: 'ghost' },
			})
		);
		expect(res.status).toBe(400);
		expect((await res.json()).ok).toBe(false);
	});

	it('maps missing collection.share capability to 403 (NO_CAPABILITY)', async () => {
		const db = getDb();
		const res = await createRoute(
			event({
				db,
				path: '/folderShares.create',
				body: { collectionId, serviceType: 'cms' },
				capabilities: [],
			})
		);
		expect(res.status).toBe(403);
		expect((await res.json()).ok).toBe(false);
	});
});
