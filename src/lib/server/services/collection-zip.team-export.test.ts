/**
 * F-03-027b — per-collection ACL filter for `buildTeamExportZip`.
 *
 * The pre-fix implementation loaded ALL team documents regardless of the
 * actor's per-collection ACL, so even an Admin-group member with
 * `settings.backup` capability could exfiltrate Restricted-Collection
 * contents that they had no `read` permission on.
 *
 * These tests pin the new behaviour:
 *   1. System admins still get every collection (DR pathway).
 *   2. Non-system actors only see collections they have `read` on.
 *   3. Skipped collections are surfaced via the `excludedCount` field
 *      (rendered as `X-Export-Excluded-Count` by the route).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import JSZip from 'jszip';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { buildTeamExportZip } from './collection-zip';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { setPermission } from './permissions';
import { collections, users } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

describe('buildTeamExportZip — per-collection ACL filter (F-03-027b)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let viewerId: string;
	let publicColId: string;
	let restrictedColId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('zip-acl-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;

		// Second user inside the same team, NOT a system admin — represents the
		// "Admin-group member with settings.backup but limited per-collection ACL"
		// case that the audit flagged.
		const viewer = takeFirst(
			await db
				.insert(users)
				.values({
					email: `zip-viewer-${Date.now()}@example.com`,
					name: 'ZIP Viewer',
					teamId,
					role: 'member',
				})
				.returning(),
			'collection-zip:teamViewer'
		);
		viewerId = viewer.id;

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
		// Since OC-1 an OPEN collection is team-readable by default — "no grant"
		// alone no longer hides it. The hidden-collection premise of this suite
		// requires the real product model: mark it restricted.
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

		// Grant viewer read on the public collection only. The restricted
		// collection has no grant for viewer → must NOT appear in their export.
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

	it('system admin exports every collection (full DR pathway)', async () => {
		const db = getDb();
		const actor = makeTestActor({
			userId: ownerId,
			teamId,
			isSystemAdmin: true,
		});
		const result = await buildTeamExportZip(db, actor, 'md');
		const files = await listZipFiles(result.body);

		expect(result.excludedCount).toBe(0);
		expect(files.some((f) => f.startsWith('PublicCollection/'))).toBe(true);
		expect(files.some((f) => f.startsWith('RestrictedCollection/'))).toBe(true);
		expect(files.some((f) => f.includes('TopSecretDoc'))).toBe(true);
	});

	it('non-admin actor without ACL on RestrictedCollection gets it skipped', async () => {
		const db = getDb();
		const actor = makeTestActor({
			userId: viewerId,
			teamId,
			capabilities: ['settings.backup'],
		});
		const result = await buildTeamExportZip(db, actor, 'md');
		const files = await listZipFiles(result.body);

		expect(result.excludedCount).toBe(1);
		expect(files.some((f) => f.startsWith('PublicCollection/'))).toBe(true);
		expect(files.some((f) => f.startsWith('RestrictedCollection/'))).toBe(false);
		expect(files.some((f) => f.includes('TopSecretDoc'))).toBe(false);
	});

	it('does NOT leak restricted-collection metadata via folder names', async () => {
		const db = getDb();
		const actor = makeTestActor({
			userId: viewerId,
			teamId,
			capabilities: ['settings.backup'],
		});
		const result = await buildTeamExportZip(db, actor, 'md');
		const files = await listZipFiles(result.body);

		const restrictedFolderLeak = files.some((f) =>
			f.toLowerCase().startsWith('restrictedcollection')
		);
		expect(restrictedFolderLeak).toBe(false);
	});

	it('granting read on RestrictedCollection includes it in the next export', async () => {
		const db = getDb();
		await setPermission(db, teamId, {
			resourceType: 'collection',
			resourceId: restrictedColId,
			userId: viewerId,
			permission: 'read_only',
		});

		const actor = makeTestActor({
			userId: viewerId,
			teamId,
			capabilities: ['settings.backup'],
		});
		const result = await buildTeamExportZip(db, actor, 'md');
		const files = await listZipFiles(result.body);

		expect(result.excludedCount).toBe(0);
		expect(files.some((f) => f.startsWith('RestrictedCollection/'))).toBe(true);
	});
});
