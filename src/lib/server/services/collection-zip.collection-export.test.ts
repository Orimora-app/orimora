/**
 * F-04-008 — per-collection ACL gate for `buildCollectionMarkdownZip`
 * and `buildCollectionHtmlZip`.
 *
 * Pre-fix the `(db, teamId, collectionId)`-signature trusted the route
 * to authorise the caller. The Cookie-session-only routes
 * (`/api/collections.export` and `/api/v1/collections.export`) used
 * `requireUser` without a per-collection ACL check, so any team-member
 * could download Restricted-Collection contents as a ZIP regardless of
 * `collection_permissions`. This test pins the post-fix behaviour:
 *
 *   1. A non-system actor WITHOUT a `read` grant on the target
 *      collection MUST NOT receive the ZIP — `assertResourceAccess`
 *      throws `AccessDeniedError(NO_PERMISSION)`.
 *   2. A non-system actor WITH a `read` grant DOES receive the ZIP.
 *   3. A `makeSystemActor`-actor (backup-cron) bypasses the gate and
 *      receives every collection regardless of ACL — DR-completeness
 *      requires this.
 *   4. Cross-team callers receive `NOT_FOUND` (not `NO_PERMISSION`) so
 *      the route's `mapAccessDeniedError` mapper returns 404 instead of
 *      403, preventing cross-team enumeration.
 *   5. Both exporters (Markdown + HTML) are gated symmetrically — a
 *      future bug in only one variant cannot leak via the other.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import JSZip from 'jszip';
import { eq } from 'drizzle-orm';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { buildCollectionMarkdownZip, buildCollectionHtmlZip } from './collection-zip';
import { AccessDeniedError, makeSystemActor } from './access-control';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { setPermission } from './permissions';
import { users, documents, collections } from '#lib/server/db/schema/index.ts';

describe('buildCollection*Zip — per-collection ACL gate (F-04-008)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let viewerId: string;
	let outsiderTeamId: string;
	let outsiderUserId: string;
	let publicColId: string;
	let restrictedColId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('coll-zip-acl-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;

		const viewer = takeFirst(
			await db
				.insert(users)
				.values({
					email: `coll-viewer-${Date.now()}@example.com`,
					name: 'Coll Viewer',
					teamId,
					role: 'member',
				})
				.returning(),
			'collection-zip:viewer'
		);
		viewerId = viewer.id;

		// Foreign team — also inside the same transaction, rolled back automatically.
		const outsider = await seedTestTeam('coll-zip-outsider-' + Date.now(), db);
		outsiderTeamId = outsider.team.id;
		outsiderUserId = outsider.user.id;

		const publicCol = await createCollection(db, {
			name: 'PublicCollection',
			teamId,
			createdById: ownerId,
		});
		publicColId = publicCol.id;
		await createDocument(db, {
			title: 'PublicDoc',
			teamId,
			collectionId: publicCol.id,
			createdById: ownerId,
		});

		const restrictedCol = await createCollection(db, {
			name: 'RestrictedCollection',
			teamId,
			createdById: ownerId,
		});
		restrictedColId = restrictedCol.id;
		// Since OC-1 an OPEN collection is team-readable by default — the
		// deny-pins below require the real product model: mark it restricted.
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedCol.id));
		await createDocument(db, {
			title: 'TopSecretDoc',
			teamId,
			collectionId: restrictedCol.id,
			createdById: ownerId,
		});

		// Viewer gets read on the public collection only — NOT on the restricted one.
		await setPermission(db, teamId, {
			resourceType: 'collection',
			resourceId: publicColId,
			userId: viewerId,
			permission: 'read_only',
		});
	});

	async function listZipFiles(body: Uint8Array): Promise<string[]> {
		const zip = await JSZip.loadAsync(body);
		return Object.entries(zip.files)
			.filter(([, f]) => !f.dir)
			.map(([name]) => name)
			.sort();
	}

	it('viewer WITHOUT read on RestrictedCollection is denied (Markdown)', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: viewerId, teamId });
		await expect(buildCollectionMarkdownZip(db, actor, restrictedColId)).rejects.toThrow(
			AccessDeniedError
		);
		await expect(buildCollectionMarkdownZip(db, actor, restrictedColId)).rejects.toMatchObject({
			code: 'NO_PERMISSION',
		});
	});

	it('viewer WITHOUT read on RestrictedCollection is denied (HTML, symmetric)', async () => {
		// Symmetry check: the HTML and MD exporters must apply the same
		// gate. A future bug that drops the check from only one variant
		// must fail loudly here.
		const db = getDb();
		const actor = makeTestActor({ userId: viewerId, teamId });
		await expect(buildCollectionHtmlZip(db, actor, restrictedColId)).rejects.toMatchObject({
			code: 'NO_PERMISSION',
		});
	});

	it('viewer WITH read on PublicCollection receives the ZIP', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: viewerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, publicColId);
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('PublicDoc'))).toBe(true);
	});

	it('should write the verified date into the head of each Markdown file', async () => {
		const result = await buildCollectionMarkdownZip(
			getDb(),
			makeTestActor({ userId: viewerId, teamId }),
			publicColId
		);
		const zip = await JSZip.loadAsync(result.body);
		const file = Object.values(zip.files).find((f) => f.name.endsWith('.md'));
		const head = ((await file?.async('string')) ?? '').split('\n---')[0] ?? '';

		expect(head).toMatch(/^---\ntitle: ".+"\nid: /);
		expect(head).toMatch(/\nverified: \d{4}-\d{2}-\d{2}T/);
	});

	it('owner of the team can export the RestrictedCollection (owner-bypass)', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, restrictedColId);
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('TopSecretDoc'))).toBe(true);
	});

	it('system actor bypasses the gate (backup-cron DR pathway)', async () => {
		const db = getDb();
		// makeSystemActor sets isSystemAdmin: true → assertResourceAccess
		// short-circuits to "admin" without consulting collection_permissions.
		// This must hold even though the system user is not a member of any
		// team (it has no row in `users`).
		const result = await buildCollectionMarkdownZip(
			db,
			makeSystemActor(teamId),
			restrictedColId
		);
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('TopSecretDoc'))).toBe(true);
	});

	it('cross-team caller gets NOT_FOUND (no enumeration leak)', async () => {
		// Outsider has no membership in `teamId` and asks for a collection
		// that does belong to it. The error code MUST be NOT_FOUND so the
		// route maps to 404 — a NO_PERMISSION here would leak that the
		// collection exists at all.
		const db = getDb();
		const actor = makeTestActor({ userId: outsiderUserId, teamId: outsiderTeamId });
		await expect(buildCollectionMarkdownZip(db, actor, publicColId)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
	});
});

/**
 * M-1 — `opts.publishedOnly` keeps drafts out of the ZIP for folder-share
 * tokens (`kb_` with `publishedOnly`). Without it, a read-only share link can
 * export the full content of every unpublished document in the collection,
 * defeating the published-only invariant that every other v1 read surface
 * enforces. Pinned for both formats.
 */
describe('buildCollection*Zip — publishedOnly filter (M-1)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let mixedColId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('coll-zip-pub-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;

		const col = await createCollection(db, {
			name: 'MixedCollection',
			teamId,
			createdById: ownerId,
		});
		mixedColId = col.id;

		await createDocument(db, {
			title: 'DraftDoc',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		const published = await createDocument(db, {
			title: 'PublishedDoc',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		await db
			.update(documents)
			.set({ publishedAt: new Date() })
			.where(eq(documents.id, published.id));
	});

	async function listZipFiles(body: Uint8Array): Promise<string[]> {
		const zip = await JSZip.loadAsync(body);
		return Object.entries(zip.files)
			.filter(([, f]) => !f.dir)
			.map(([name]) => name)
			.sort();
	}

	it('default (no opts) exports drafts AND published — cookie/backup behaviour', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, mixedColId);
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('DraftDoc'))).toBe(true);
		expect(files.some((f) => f.includes('PublishedDoc'))).toBe(true);
	});

	it('publishedOnly excludes drafts (Markdown)', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionMarkdownZip(db, actor, mixedColId, {
			publishedOnly: true,
		});
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('DraftDoc'))).toBe(false);
		expect(files.some((f) => f.includes('PublishedDoc'))).toBe(true);
	});

	it('publishedOnly excludes drafts (HTML, symmetric)', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId });
		const result = await buildCollectionHtmlZip(db, actor, mixedColId, { publishedOnly: true });
		const files = await listZipFiles(result.body);
		expect(files.some((f) => f.includes('DraftDoc'))).toBe(false);
		expect(files.some((f) => f.includes('PublishedDoc'))).toBe(true);
	});
});
