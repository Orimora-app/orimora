/**
 * A3-H-9/10/11 + A3-M-16 — restricted-collection read gate on the internal
 * document content/metadata routes (export, revisionDiff, revisions,
 * convertToTemplate). Each route loads a document by id and must deny a team
 * member who is excluded from the document's restricted collection, returning a
 * generic 404 (no enumeration leak), while still serving the document's owner.
 *
 * The single-document gate (`canReadDocument`) itself is unit-tested in
 * `services/document-read-access.test.ts`; these tests pin that each route
 * actually invokes it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import { createCollection } from '$lib/server/services/collections';
import { createDocument } from '$lib/server/services/documents';
import { collections, users, type User } from '$lib/server/db/schema';
import type { Capability } from '$lib/server/policies/capabilities';

import { GET as exportGet } from './documents.export/+server';
import { GET as revisionDiffGet } from './documents.revisionDiff/+server';
import { GET as revisionsGet } from './documents.revisions/+server';
import { POST as convertToTemplatePost } from './documents.convertToTemplate/+server';

describe('Restricted-collection read gate — internal document routes', () => {
	const { getDb } = useTestTransaction();

	let owner: User; // created the restricted doc → may read it
	let excluded: User; // plain member, no ACL grant → must be denied
	let restrictedDocId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('restricted-routes-' + Date.now(), db);
		const teamId = seed.team.id;
		owner = seed.user;

		excluded = takeFirst(
			await db
				.insert(users)
				.values({
					email: `excluded-${Date.now()}@example.com`,
					name: 'Excluded Member',
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'seed excluded member'
		);

		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId,
			createdById: owner.id,
		});
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restricted.id));

		restrictedDocId = (
			await createDocument(db, {
				title: 'Secret doc',
				teamId,
				collectionId: restricted.id,
				createdById: owner.id,
			})
		).id;
	});

	describe('GET documents.export', () => {
		it('denies an excluded member (404)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: excluded,
				method: 'GET',
				path: '/documents.export',
				searchParams: { id: restrictedDocId, format: 'markdown' },
			});
			// export uses `throw error(404)` (SvelteKit HttpError) for not-found.
			await expect(exportGet(event)).rejects.toMatchObject({ status: 404 });
		});

		it('serves the document owner (200)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: owner,
				method: 'GET',
				path: '/documents.export',
				searchParams: { id: restrictedDocId, format: 'markdown' },
			});
			const res = await exportGet(event);
			expect(res.status).toBe(200);
		});
	});

	describe('GET documents.revisions', () => {
		it('denies an excluded member (404)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: excluded,
				method: 'GET',
				path: '/documents.revisions',
				searchParams: { id: restrictedDocId },
			});
			// revisions uses `throw error(404)` (SvelteKit HttpError) for not-found.
			await expect(revisionsGet(event)).rejects.toMatchObject({ status: 404 });
		});

		it('serves the document owner (200)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: owner,
				method: 'GET',
				path: '/documents.revisions',
				searchParams: { id: restrictedDocId },
			});
			const res = await revisionsGet(event);
			expect(res.status).toBe(200);
		});
	});

	describe('GET documents.revisionDiff', () => {
		it('denies an excluded member before loading revisions (404)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: excluded,
				method: 'GET',
				path: '/documents.revisionDiff',
				searchParams: {
					documentId: restrictedDocId,
					fromId: '00000000-0000-4000-8000-000000000001',
					toId: '00000000-0000-4000-8000-000000000002',
				},
			});
			const res = await revisionDiffGet(event);
			expect(res.status).toBe(404);
		});
	});

	describe('POST documents.convertToTemplate', () => {
		const caps = new Set<Capability>(['template.create']);

		it('denies an excluded member who holds the capability (404, not 403)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: excluded,
				method: 'POST',
				path: '/documents.convertToTemplate',
				body: { documentId: restrictedDocId },
				capabilities: caps,
			});
			const res = await convertToTemplatePost(event);
			expect(res.status).toBe(404);
		});

		it('lets the owner convert their own restricted doc (201)', async () => {
			const event = createApiRequestEvent({
				db: getDb(),
				user: owner,
				method: 'POST',
				path: '/documents.convertToTemplate',
				body: { documentId: restrictedDocId },
				capabilities: caps,
			});
			const res = await convertToTemplatePost(event);
			expect(res.status).toBe(201);
		});
	});
});
