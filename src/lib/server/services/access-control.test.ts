import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import {
	assertResourceAccess,
	AccessDeniedError,
	filterReadableResources,
	makeSystemActor,
	SYSTEM_USER_ID,
	type ResourceSpec,
} from './access-control';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { setPermission } from './permissions';
import { createGroup, addGroupMember } from './groups';
import { documents, collections } from '#lib/server/db/schema/index.ts';

/**
 * Integration tests for the Strang-1 Foundation helper (ADR 0003).
 *
 * Covers:
 *  - System-admin bypass
 *  - Team isolation (NOT_FOUND on cross-team / non-existent)
 *  - Capability gate (NO_CAPABILITY)
 *  - Owner bypass for read/write (intentional edge case)
 *  - Owner does NOT bypass admin
 *  - Effective permission resolution (per-user, per-group, collection→doc inheritance)
 *  - Fail-closed behaviour (no explicit grant → NO_PERMISSION)
 *  - makeSystemActor factory shape + total bypass
 */
describe('assertResourceAccess (Strang 1 Foundation)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;
	let documentId: string;
	let otherTeamId: string;
	let otherUserId: string;
	let otherDocumentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('access-' + Date.now(), db);
		teamId = seed.team.id;
		userId = seed.user.id;

		const collection = await createCollection(db, {
			name: 'AccessTest Collection',
			teamId,
			createdById: userId,
		});
		collectionId = collection.id;

		const doc = await createDocument(db, {
			title: 'AccessTest Doc',
			teamId,
			collectionId,
			createdById: userId,
		});
		documentId = doc.id;

		const otherSeed = await seedTestTeam('access-other-' + Date.now(), db);
		otherTeamId = otherSeed.team.id;
		otherUserId = otherSeed.user.id;
		const otherCol = await createCollection(db, {
			name: 'Other Col',
			teamId: otherTeamId,
			createdById: otherUserId,
		});
		const otherDoc = await createDocument(db, {
			title: 'Other Doc',
			teamId: otherTeamId,
			collectionId: otherCol.id,
			createdById: otherUserId,
		});
		otherDocumentId = otherDoc.id;
	});

	const documentResource = (): ResourceSpec => ({ kind: 'document', id: documentId });

	// ── Capability Gate ──────────────────────────────────────────────────────

	describe('capability gate', () => {
		it('throws NO_CAPABILITY when actor lacks the required capability', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			await expect(
				assertResourceAccess(db, actor, documentResource(), 'write', {
					capability: 'document.create',
				})
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.create',
			});
		});

		it('does not perform DB lookup when capability check fails first', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const nonExistent: ResourceSpec = {
				kind: 'document',
				id: '00000000-0000-0000-0000-000000000001',
			};
			// If the capability gate were bypassed we'd see NOT_FOUND, not NO_CAPABILITY.
			await expect(
				assertResourceAccess(db, actor, nonExistent, 'write', {
					capability: 'document.create',
				})
			).rejects.toMatchObject({ code: 'NO_CAPABILITY' });
		});

		it('skips capability check when no capability is requested', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const result = await assertResourceAccess(db, actor, documentResource(), 'read');
			expect(result.isOwner).toBe(true);
		});
	});

	// ── Team Isolation ───────────────────────────────────────────────────────

	describe('team isolation', () => {
		it('throws NOT_FOUND for documents in another team', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				capabilities: ['document.create'],
			});
			await expect(
				assertResourceAccess(db, actor, { kind: 'document', id: otherDocumentId }, 'read')
			).rejects.toMatchObject({ code: 'NOT_FOUND' });
		});

		it('throws NOT_FOUND for non-existent documents (no enumeration)', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				capabilities: ['document.create'],
			});
			await expect(
				assertResourceAccess(
					db,
					actor,
					{ kind: 'document', id: '00000000-0000-0000-0000-000000000099' },
					'read'
				)
			).rejects.toMatchObject({ code: 'NOT_FOUND' });
		});

		it('throws NOT_FOUND for collections in another team', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				capabilities: ['collection.create'],
			});
			await expect(
				assertResourceAccess(
					db,
					actor,
					{ kind: 'collection', id: '00000000-0000-0000-0000-000000000088' },
					'read'
				)
			).rejects.toMatchObject({ code: 'NOT_FOUND' });
		});
	});

	// ── System-Admin Bypass ──────────────────────────────────────────────────

	describe('system-admin bypass', () => {
		it('isSystemAdmin bypasses NO_CAPABILITY', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				isSystemAdmin: true,
				capabilities: [],
			});
			const result = await assertResourceAccess(db, actor, documentResource(), 'admin', {
				capability: 'document.delete_any',
			});
			expect(result).toEqual({ permission: 'admin', isOwner: false });
		});

		it('isSystemAdmin bypasses NOT_FOUND (does not even hit DB)', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				isSystemAdmin: true,
				capabilities: [],
			});
			const result = await assertResourceAccess(
				db,
				actor,
				{ kind: 'document', id: '00000000-0000-0000-0000-000000000077' },
				'admin'
			);
			expect(result.permission).toBe('admin');
		});
	});

	// ── Owner Bypass ─────────────────────────────────────────────────────────

	describe('owner bypass', () => {
		it('owner passes read check without explicit permission', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: ['document.create'] });
			const result = await assertResourceAccess(db, actor, documentResource(), 'read');
			expect(result.isOwner).toBe(true);
			expect(result.permission).toBe('admin');
		});

		it('owner passes write check without explicit permission', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: ['document.create'] });
			const result = await assertResourceAccess(db, actor, documentResource(), 'write', {
				capability: 'document.create',
			});
			expect(result.isOwner).toBe(true);
		});

		it('owner does NOT bypass admin check (admin requires explicit permission)', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId,
				teamId,
				capabilities: ['collection.manage_permissions'],
			});
			// Owner of doc but no admin permission set → fall through to permission resolution.
			// No collection-level admin perm exists → fail closed.
			await expect(
				assertResourceAccess(db, actor, documentResource(), 'admin', {
					capability: 'collection.manage_permissions',
				})
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });
		});

		it('non-owner in an OPEN collection resolves the team default (OC-1)', async () => {
			const db = getDb();
			const actor = makeTestActor({
				userId: '00000000-0000-0000-0000-000000000033',
				teamId,
				capabilities: ['document.create'],
			});
			// Design doc 2026-08-13 §3: open (non-restricted) collection ⇒ every
			// team member holds TEAM_DEFAULT_PERMISSION — read AND write resolve.
			const result = await assertResourceAccess(db, actor, documentResource(), 'read');
			expect(result.isOwner).toBe(false);
			expect(result.permission).toBe('read_write');
		});

		it('non-owner in a RESTRICTED collection without grant fails closed (F-02-013)', async () => {
			const db = getDb();
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, collectionId));
			try {
				const actor = makeTestActor({
					userId: '00000000-0000-0000-0000-000000000033',
					teamId,
					capabilities: ['document.create'],
				});
				await expect(
					assertResourceAccess(db, actor, documentResource(), 'read')
				).rejects.toMatchObject({ code: 'NO_PERMISSION' });
			} finally {
				await db
					.update(collections)
					.set({ isRestricted: false })
					.where(eq(collections.id, collectionId));
			}
		});

		it('orphan resource (createdById = NULL) is never owned by anyone', async () => {
			const db = getDb();
			await db
				.update(documents)
				.set({ createdById: null })
				.where(eq(documents.id, documentId));
			try {
				const actor = makeTestActor({
					userId,
					teamId,
					capabilities: ['document.create'],
				});
				// The ownership property under test: the owner bypass (which would
				// yield permission 'admin') must NOT fire for an orphan. Resolution
				// falls through to the open-collection team default instead.
				const result = await assertResourceAccess(db, actor, documentResource(), 'read');
				expect(result.isOwner).toBe(false);
				expect(result.permission).toBe('read_write');
			} finally {
				await db
					.update(documents)
					.set({ createdById: userId })
					.where(eq(documents.id, documentId));
			}
		});
	});

	// ── Effective Permission Resolution ─────────────────────────────────────

	describe('effective permission resolution', () => {
		let secondUserId: string;

		beforeAll(async () => {
			const db = getDb();
			const u = takeFirst(
				await db
					.insert((await import('#lib/server/db/schema/index.ts')).users)
					.values({
						email: `access-2nd-${Date.now()}@example.com`,
						name: 'Second User',
						teamId,
						role: 'member',
					})
					.returning(),
				'access-control:secondUser'
			);
			secondUserId = u.id;
		});

		it('user with read_write permission passes write check', async () => {
			const db = getDb();
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: documentId,
				userId: secondUserId,
				permission: 'read_write',
			});

			const actor = makeTestActor({
				userId: secondUserId,
				teamId,
				capabilities: ['document.create'],
			});
			const result = await assertResourceAccess(db, actor, documentResource(), 'write');
			expect(result.permission).toBe('read_write');
			expect(result.isOwner).toBe(false);
		});

		it('user with read_only permission fails write check (NO_PERMISSION)', async () => {
			const db = getDb();
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: documentId,
				userId: secondUserId,
				permission: 'read_only',
			});

			const actor = makeTestActor({
				userId: secondUserId,
				teamId,
				capabilities: ['document.create'],
			});
			await expect(
				assertResourceAccess(db, actor, documentResource(), 'write')
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });
		});

		it('user with admin permission passes admin check', async () => {
			const db = getDb();
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: documentId,
				userId: secondUserId,
				permission: 'admin',
			});

			const actor = makeTestActor({
				userId: secondUserId,
				teamId,
				capabilities: ['document.delete_any'],
			});
			const result = await assertResourceAccess(db, actor, documentResource(), 'admin');
			expect(result.permission).toBe('admin');
		});

		it('group permission grants access via group membership', async () => {
			const db = getDb();
			const group = await createGroup(db, teamId, userId, { name: `tg-${Date.now()}` });
			await addGroupMember(db, group.id, secondUserId);

			// Reset direct user permission to none (should fall through to group ACL).
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: documentId,
				userId: secondUserId,
				permission: 'read_only',
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: documentId,
				groupId: group.id,
				permission: 'read_write',
			});

			const actor = makeTestActor({
				userId: secondUserId,
				teamId,
				capabilities: ['document.create'],
			});
			const result = await assertResourceAccess(db, actor, documentResource(), 'write');
			expect(result.permission).toBe('read_write');
		});

		it('collection permission inherits to documents (no doc-level grant)', async () => {
			const db = getDb();
			const isolatedCol = await createCollection(db, {
				name: `inh-col-${Date.now()}`,
				teamId,
				createdById: userId,
			});
			const inheritedDoc = await createDocument(db, {
				title: 'Inherited',
				teamId,
				collectionId: isolatedCol.id,
				createdById: userId,
			});

			await setPermission(db, teamId, {
				resourceType: 'collection',
				resourceId: isolatedCol.id,
				userId: secondUserId,
				permission: 'read_write',
			});

			const actor = makeTestActor({
				userId: secondUserId,
				teamId,
				capabilities: ['document.create'],
			});
			const result = await assertResourceAccess(
				db,
				actor,
				{ kind: 'document', id: inheritedDoc.id },
				'write'
			);
			expect(result.permission).toBe('read_write');
		});
	});

	// ── makeSystemActor Factory ──────────────────────────────────────────────

	describe('makeSystemActor', () => {
		it('returns a fresh actor with SYSTEM_USER_ID and isSystemAdmin=true', () => {
			const a = makeSystemActor(teamId);
			expect(a.userId).toBe(SYSTEM_USER_ID);
			expect(a.teamId).toBe(teamId);
			expect(a.isSystemAdmin).toBe(true);
			expect(a.capabilities.size).toBe(0);
		});

		it('returns a NEW object each call (not a singleton — racy in concurrent cron)', () => {
			const a = makeSystemActor('t1');
			const b = makeSystemActor('t2');
			expect(a).not.toBe(b);
			expect(a.teamId).toBe('t1');
			expect(b.teamId).toBe('t2');
		});

		it('system actor passes any check (full bypass)', async () => {
			const db = getDb();
			const actor = makeSystemActor(teamId);
			const result = await assertResourceAccess(db, actor, documentResource(), 'admin', {
				capability: 'document.delete_any',
			});
			expect(result).toEqual({ permission: 'admin', isOwner: false });
		});
	});

	// ── AccessDeniedError shape ──────────────────────────────────────────────

	describe('AccessDeniedError', () => {
		it('has structured fields (code, resource, capability)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			try {
				await assertResourceAccess(db, actor, documentResource(), 'write', {
					capability: 'document.create',
				});
				expect.fail('expected AccessDeniedError');
			} catch (err) {
				expect(err).toBeInstanceOf(AccessDeniedError);
				const e = err as AccessDeniedError;
				expect(e.code).toBe('NO_CAPABILITY');
				expect(e.resource).toEqual({ kind: 'document', id: documentId });
				expect(e.capability).toBe('document.create');
			}
		});
	});

	// ── Bulk-Filter (F-02-011 N+1 closure) ───────────────────────────────────

	describe('filterReadableResources (F-02-011 bulk filter)', () => {
		it('returns empty array for empty input (zero queries)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			expect(await filterReadableResources(db, actor, 'collection', [])).toEqual([]);
		});

		it('system admin bypasses all checks (returns input as-is)', async () => {
			const db = getDb();
			const actor = makeSystemActor(teamId);
			const ids = [collectionId, otherDocumentId, 'a'.repeat(36)];
			expect(await filterReadableResources(db, actor, 'collection', ids)).toEqual(ids);
		});

		it('returns empty array when capability gate is configured and missing', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const result = await filterReadableResources(db, actor, 'collection', [collectionId], {
				capability: 'document.create',
			});
			expect(result).toEqual([]);
		});

		it('owner-bypass: owner sees their own resources without explicit ACL', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const result = await filterReadableResources(db, actor, 'collection', [collectionId]);
			expect(result).toEqual([collectionId]);
		});

		it('drops foreign-team and non-existent IDs silently', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const fakeId = '00000000-0000-0000-0000-000000000099';
			const result = await filterReadableResources(db, actor, 'collection', [
				collectionId,
				fakeId,
			]);
			expect(result).toEqual([collectionId]);
		});

		it('non-owner without ACL on an OPEN collection passes the filter (team default, OC-1)', async () => {
			const db = getDb();
			const seed = await seedTestTeam('access-bulk-stranger-' + Date.now(), db);
			// `seedTestTeam` defaults to `isSystemAdmin: true` which would
			// bypass the filter. Override that explicitly here.
			const stranger = makeTestActor({
				userId: seed.user.id,
				teamId,
				capabilities: [],
			});
			const result = await filterReadableResources(db, stranger, 'collection', [
				collectionId,
			]);
			// List ↔ single-check equivalence (A3): the open-collection team
			// default applies in the bulk filter exactly as in assertResourceAccess.
			expect(result).toEqual([collectionId]);
		});

		it('non-owner without ACL on a RESTRICTED collection is filtered out (fail-closed)', async () => {
			const db = getDb();
			const restrictedCol = await createCollection(db, {
				name: 'Bulk Restricted Col',
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const seed = await seedTestTeam('access-bulk-restr-' + Date.now(), db);
			const stranger = makeTestActor({
				userId: seed.user.id,
				teamId,
				capabilities: [],
			});
			const result = await filterReadableResources(db, stranger, 'collection', [
				restrictedCol.id,
			]);
			expect(result).toEqual([]);
		});

		it('non-owner WITH explicit ACL grant passes the filter', async () => {
			const db = getDb();
			const seed = await seedTestTeam('access-bulk-grant-' + Date.now(), db);
			const granteeUserId = seed.user.id;
			await setPermission(db, teamId, {
				resourceType: 'collection',
				resourceId: collectionId,
				userId: granteeUserId,
				permission: 'read_only',
			});

			const grantee = makeTestActor({
				userId: granteeUserId,
				teamId,
				capabilities: [],
			});
			const result = await filterReadableResources(db, grantee, 'collection', [collectionId]);
			expect(result).toEqual([collectionId]);
		});

		it('preserves input order in the filtered subset', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, capabilities: [] });
			const otherCol = await createCollection(db, {
				name: 'Other Owned Col',
				teamId,
				createdById: userId,
			});
			const ids = [otherCol.id, collectionId];
			const result = await filterReadableResources(db, actor, 'collection', ids);
			expect(result).toEqual(ids);
		});
	});
});
