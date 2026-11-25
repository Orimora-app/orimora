/**
 * documents.convertToTemplate route — P0-5 (audit 2026-06-19).
 *
 * The handler reads the source document by id+teamId without a deletedAt filter
 * and `canReadDocument` does not filter trashed docs either, so a soft-deleted
 * (trashed) document could be resurrected into a team-readable template. A
 * trashed source must yield 404.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { POST as convertToTemplate } from './documents.convertToTemplate/+server';
import { createDocument } from '#lib/server/services/documents.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import type { User } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

describe('documents.convertToTemplate route — trashed docs (P0-5)', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('cvt-' + Date.now(), db);
		// Owner of the doc, NOT a system admin → exercises the real read check.
		user = { ...seeded.user, isSystemAdmin: false };
		teamId = seeded.team.id;
		const col = await createCollection(db, { name: 'Templates', teamId, createdById: user.id });
		collectionId = col.id;
	});

	function event(body: unknown) {
		return createApiRequestEvent({
			db: getDb(),
			user,
			method: 'POST',
			path: '/documents.convertToTemplate',
			body,
			capabilities: new Set<Capability>(['template.create']),
		});
	}

	it('converts a live document to a template (201)', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: user.id,
			collectionId,
			title: 'Live Doc',
		});
		const res = await convertToTemplate(event({ documentId: doc.id }));
		expect(res.status).toBe(201);
	});

	it('returns 404 for a soft-deleted document', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: user.id,
			collectionId,
			title: 'Trash Doc',
		});
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));

		const res = await convertToTemplate(event({ documentId: doc.id }));
		expect(res.status).toBe(404);
	});
});
