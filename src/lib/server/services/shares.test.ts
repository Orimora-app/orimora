/**
 * F-03-009 — Cross-Team-Share-Pollution defense.
 *
 * Three sub-vulnerabilities pinned by these tests:
 *   1. createShare must reject foreign-team documentIds (no INSERT)
 *   2. createShare must reject trashed documents (no resurrected shares)
 *   3. getShareByUrlId must enforce shares.teamId === documents.teamId
 *      in its INNER JOIN, so a manually-tampered cross-team share row
 *      cannot leak a foreign team's content via the public URL
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { createShare, getShareByUrlId, ShareDocumentNotFound } from './shares';
import type { ReadAccessContext } from './access-control';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { setPermission } from './permissions';
import { collections, documents, shares, users } from '#lib/server/db/schema/index.ts';

describe('shares — cross-team protection (F-03-009)', () => {
	const { getDb } = useTestTransaction();
	let teamA: string;
	let teamB: string;
	let userA: string;
	let accessA: ReadAccessContext;
	let docA: string;
	let docB: string;

	beforeAll(async () => {
		const db = getDb();
		const a = await seedTestTeam('shares-A-' + Date.now(), db);
		teamA = a.team.id;
		userA = a.user.id;
		accessA = { userId: userA, teamId: teamA, isSystemAdmin: a.user.isSystemAdmin ?? false };
		const colA = await createCollection(db, {
			name: 'A',
			teamId: teamA,
			createdById: userA,
		});
		const dA = await createDocument(db, {
			title: 'OwnedByA',
			teamId: teamA,
			collectionId: colA.id,
			createdById: userA,
		});
		docA = dA.id;

		const b = await seedTestTeam('shares-B-' + Date.now(), db);
		teamB = b.team.id;
		const colB = await createCollection(db, {
			name: 'B',
			teamId: teamB,
			createdById: b.user.id,
		});
		const dB = await createDocument(db, {
			title: 'OwnedByB',
			teamId: teamB,
			collectionId: colB.id,
			createdById: b.user.id,
		});
		docB = dB.id;
	});

	describe('createShare — document-team-ownership pre-check', () => {
		it('rejects creating a share for a document in a foreign team', async () => {
			const db = getDb();
			await expect(createShare(db, accessA, docB)).rejects.toBeInstanceOf(
				ShareDocumentNotFound
			);

			const rows = await db
				.select({ id: shares.id })
				.from(shares)
				.where(eq(shares.documentId, docB));
			expect(rows).toHaveLength(0);
		});

		it('rejects creating a share for a trashed document', async () => {
			const db = getDb();
			await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, docA));

			try {
				await expect(createShare(db, accessA, docA)).rejects.toBeInstanceOf(
					ShareDocumentNotFound
				);
			} finally {
				await db.update(documents).set({ deletedAt: null }).where(eq(documents.id, docA));
			}
		});

		it('accepts creating a share for an own-team live document', async () => {
			const db = getDb();
			const share = await createShare(db, accessA, docA);
			expect(share).toMatchObject({
				teamId: teamA,
				documentId: docA,
				published: true,
			});
			expect(typeof share!.urlId).toBe('string');
		});

		// H-4: a member without read access to a document in a restricted
		// collection must not be able to expose it on a public share URL.
		it('rejects sharing a restricted-collection document the actor cannot read', async () => {
			const db = getDb();

			const restricted = await createCollection(db, {
				name: 'Restricted-' + Date.now(),
				teamId: teamA,
				createdById: userA,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restricted.id));

			const secret = await createDocument(db, {
				title: 'Secret',
				teamId: teamA,
				collectionId: restricted.id,
				createdById: userA, // owned by admin, NOT the member below
			});

			const member = takeFirst(
				await db
					.insert(users)
					.values({
						email: `share-member-${Date.now()}@example.com`,
						name: 'Share Member',
						teamId: teamA,
						isSystemAdmin: false,
					})
					.returning(),
				'seed share member'
			);
			const memberAccess: ReadAccessContext = {
				userId: member.id,
				teamId: teamA,
				isSystemAdmin: false,
			};

			await expect(createShare(db, memberAccess, secret.id)).rejects.toBeInstanceOf(
				ShareDocumentNotFound
			);
			const rows = await db
				.select({ id: shares.id })
				.from(shares)
				.where(eq(shares.documentId, secret.id));
			expect(rows).toHaveLength(0);

			// Once granted collection access, the same member CAN share it.
			await setPermission(db, teamA, {
				resourceType: 'collection',
				resourceId: restricted.id,
				userId: member.id,
				permission: 'read_only',
			});
			const share = await createShare(db, memberAccess, secret.id);
			expect(share).toMatchObject({ documentId: secret.id, published: true });
		});
	});

	describe('getShareByUrlId — INNER JOIN team-isolation', () => {
		it('does NOT resolve a tampered cross-team share row', async () => {
			const db = getDb();

			// Manually fabricate a corrupt share: teamId points to teamA but
			// documentId points to teamB's doc. This is the post-exploit /
			// post-DB-tamper / future-bug-regression state we are defending
			// against. The INNER JOIN with `shares.teamId = documents.teamId`
			// must silently drop it.
			const tamperedUrlId = 'cross-team-tamper-' + Date.now();
			await db.insert(shares).values({
				teamId: teamA,
				documentId: docB,
				createdById: userA,
				published: true,
				includeChildDocuments: false,
				urlId: tamperedUrlId,
			});

			const result = await getShareByUrlId(db, tamperedUrlId);
			expect(result).toBeNull();
		});

		it('does NOT resolve a share whose document is trashed', async () => {
			const db = getDb();

			// Re-use docA: create a fresh share, then trash the doc.
			const share = await createShare(db, accessA, docA);
			await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, docA));

			try {
				const result = await getShareByUrlId(db, share!.urlId);
				expect(result).toBeNull();
			} finally {
				await db.update(documents).set({ deletedAt: null }).where(eq(documents.id, docA));
			}
		});

		it('does NOT resolve an unpublished share', async () => {
			const db = getDb();

			// Drop any existing share for docA so createShare actually inserts.
			await db.delete(shares).where(eq(shares.documentId, docA));

			const share = await createShare(db, accessA, docA);
			await db.update(shares).set({ published: false }).where(eq(shares.id, share!.id));

			const result = await getShareByUrlId(db, share!.urlId);
			expect(result).toBeNull();
		});
	});

	describe('createShare — one share per document (A3-M-36)', () => {
		it('repeated calls return the same share, never a duplicate row', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Idempotent share',
				teamId: teamA,
				createdById: userA,
			});

			const first = await createShare(db, accessA, doc.id);
			const second = await createShare(db, accessA, doc.id);

			// Same row returned both times — no second share minted.
			expect(second!.id).toBe(first!.id);
			expect(second!.urlId).toBe(first!.urlId);

			const rows = await db
				.select({ id: shares.id })
				.from(shares)
				.where(eq(shares.documentId, doc.id));
			expect(rows).toHaveLength(1);
		});

		it('concurrent createShare calls converge on exactly one row', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Race share',
				teamId: teamA,
				createdById: userA,
			});

			const results = await Promise.allSettled(
				Array.from({ length: 6 }, () => createShare(db, accessA, doc.id))
			);
			const ok = results.filter(
				(r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createShare>>> =>
					r.status === 'fulfilled'
			);
			expect(ok.length).toBeGreaterThan(0);

			// Every successful caller saw the SAME share id (no duplicate minted).
			const ids = new Set(ok.map((r) => r.value!.id));
			expect(ids.size).toBe(1);

			const rows = await db
				.select({ id: shares.id })
				.from(shares)
				.where(eq(shares.documentId, doc.id));
			expect(rows).toHaveLength(1);
		});
	});
});
