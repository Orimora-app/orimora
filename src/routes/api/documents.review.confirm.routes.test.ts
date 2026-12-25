/**
 * Route concerns of the review confirmation: validation, the session-only rule,
 * the write gate and the audit entry. The service has its own integration suite.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { Server } from '@hocuspocus/server';
import { and, eq } from 'drizzle-orm';
import { POST as confirm } from './documents.review.confirm/+server';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { makeTestCollabServer } from '../../tests/helpers/collab';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { auditEvents, documentReviews } from '#lib/server/db/schema/index.ts';

const collab = vi.hoisted(() => ({ server: null as Server | null }));
vi.mock('#lib/server/collaboration/hocuspocus.ts', () => ({
	getCollaborationServer: () => {
		if (!collab.server) throw new Error('No collaboration server for this test');
		return collab.server;
	},
}));

function postEvent(body: unknown, locals: Record<string, unknown>): RequestEvent {
	return {
		locals: { session: undefined, apiKey: null, capabilities: new Set(), ...locals },
		route: { id: '/api/documents.review.confirm' },
		getClientAddress: () => '127.0.0.1',
		request: new Request('http://localhost/api/documents.review.confirm', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
}

describe('POST /api/documents.review.confirm', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let documentId: string;

	beforeEach(async () => {
		const db = getDb();
		collab.server = makeTestCollabServer(db);
		const seed = await seedTestTeam('reviewroute-' + crypto.randomUUID(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'RR', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'RR',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;
	});

	const ownerLocals = () => ({
		db: getDb(),
		user: { id: ownerId, teamId, isSystemAdmin: true },
		capabilities: new Set(['document.create']),
	});
	const reviews = () =>
		getDb().select().from(documentReviews).where(eq(documentReviews.documentId, documentId));

	it('should confirm the document and leave an audit entry with the confirmed state', async () => {
		const res = await confirm(postEvent({ documentId }, ownerLocals()));

		expect(res.status).toBe(201);
		const json = await res.json();
		expect(json.data.maintenance).toMatchObject({
			changedSinceVerified: false,
			repeatedConfirmations: false,
			lastReview: { reviewedAt: json.data.reviewedAt },
		});
		const [review] = await reviews();
		expect(review?.reviewerUserId).toBe(ownerId);
		const audit = await getDb()
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.teamId, teamId),
					eq(auditEvents.action, 'document.review.confirm')
				)
			);
		expect(audit).toHaveLength(1);
		expect(audit[0]).toMatchObject({ actorId: ownerId, resourceId: documentId });
		expect(audit[0]?.metadata).toMatchObject({
			reviewId: review?.id,
			contentHash: review?.contentHash,
			bodyVersion: review?.bodyVersion,
		});
	});

	it('should answer 400 without a document id', async () => {
		const res = await confirm(postEvent({ nope: true }, ownerLocals()));

		expect(res.status).toBe(400);
	});

	it('should answer 404 for a document that does not exist', async () => {
		const res = await confirm(postEvent({ documentId: crypto.randomUUID() }, ownerLocals()));

		expect(res.status).toBe(404);
	});

	it('should refuse an API key, whoever owns it', async () => {
		const res = await confirm(
			postEvent({ documentId }, { ...ownerLocals(), apiKey: { id: crypto.randomUUID() } })
		);

		expect(res.status).toBe(403);
		expect(await reviews()).toHaveLength(0);
	});

	it('should refuse someone without write access', async () => {
		const db = getDb();
		const other = await seedTestTeam('reviewroute-other-' + crypto.randomUUID(), db);

		const res = await confirm(
			postEvent({ documentId }, { db, user: { id: other.user.id, teamId: other.team.id } })
		);

		expect(res.status).toBe(403);
		expect(await reviews()).toHaveLength(0);
	});
});
