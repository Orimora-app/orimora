import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createDocument } from './documents';
import { permanentlyDeleteDocument, emptyTrash } from './document-cleanup';
import { setPermission } from './permissions';
import { createCollection } from './collections';
import { documents, users } from '#lib/server/db/schema/index.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import type { Capability } from '#lib/server/policies/capabilities.ts';

// H-1 (audit/2026-06-29-documents-decomposition-audit.md): the hard-delete path
// must require the SAME authority as the soft-delete (write + document.delete_any
// for non-owners) and must never destroy a live (non-trashed) document.
describe('document-cleanup — permanent deletion authorization (H-1)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let memberId: string;
	let collectionId: string;

	const writeCap: Capability[] = ['document.create'];
	const purgeCaps: Capability[] = ['document.create', 'document.delete_any'];

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('doc-cleanup-' + Date.now(), db);
		teamId = team.id;
		ownerId = user.id;

		const member = takeFirst(
			await db
				.insert(users)
				.values({
					email: `doc-cleanup-member-${Date.now()}@example.com`,
					name: 'Cleanup Member',
					teamId,
					role: 'member',
				})
				.returning(),
			'cleanup:member'
		);
		memberId = member.id;

		const col = await createCollection(db, { name: 'Cleanup', teamId, createdById: ownerId });
		collectionId = col.id;
	});

	/**
	 * Creates a document owned by `ownerId`, optionally grants a per-user ACL
	 * (while the doc is still live — `setPermission` ignores trashed docs), then
	 * moves it to trash.
	 */
	async function makeTrashedDoc(
		db: ReturnType<typeof getDb>,
		title: string,
		grant?: { userId: string; permission: 'read_only' | 'read_write' }
	) {
		const doc = await createDocument(db, { title, teamId, createdById: ownerId, collectionId });
		if (grant) {
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: grant.userId,
				permission: grant.permission,
			});
		}
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));
		return doc;
	}

	async function docExists(db: ReturnType<typeof getDb>, id: string) {
		const rows = await db
			.select({ id: documents.id })
			.from(documents)
			.where(eq(documents.id, id));
		return rows.length > 0;
	}

	it('lets the owner permanently delete their own trashed document', async () => {
		const db = getDb();
		const doc = await makeTrashedDoc(db, 'Owner Purge');
		const owner = makeTestActor({ userId: ownerId, teamId, capabilities: writeCap });

		const result = await permanentlyDeleteDocument(db, owner, doc.id);

		expect(result?.id).toBe(doc.id);
		expect(await docExists(db, doc.id)).toBe(false);
	});

	it('lets a non-owner member WITH document.delete_any purge a trashed document', async () => {
		const db = getDb();
		const doc = await makeTrashedDoc(db, 'Member Purge OK', {
			userId: memberId,
			permission: 'read_write',
		});
		const member = makeTestActor({ userId: memberId, teamId, capabilities: purgeCaps });

		const result = await permanentlyDeleteDocument(db, member, doc.id);

		expect(result?.id).toBe(doc.id);
		expect(await docExists(db, doc.id)).toBe(false);
	});

	it('denies a member WITHOUT document.delete_any even with read_write ACL (NO_CAPABILITY)', async () => {
		const db = getDb();
		const doc = await makeTrashedDoc(db, 'Member Purge Denied', {
			userId: memberId,
			permission: 'read_write',
		});
		const member = makeTestActor({ userId: memberId, teamId, capabilities: writeCap });

		await expect(permanentlyDeleteDocument(db, member, doc.id)).rejects.toMatchObject({
			name: 'AccessDeniedError',
			code: 'NO_CAPABILITY',
		});
		// The trashed document must survive a denied purge.
		expect(await docExists(db, doc.id)).toBe(true);
	});

	it('refuses to hard-delete a LIVE (non-trashed) document (deletedAt guard)', async () => {
		const db = getDb();
		// Owner with full purge rights — the only thing stopping deletion is that the
		// document is not in the trash.
		const live = await createDocument(db, {
			title: 'Live Doc',
			teamId,
			createdById: ownerId,
			collectionId,
		});
		const owner = makeTestActor({ userId: ownerId, teamId, capabilities: purgeCaps });

		const result = await permanentlyDeleteDocument(db, owner, live.id);

		expect(result).toBeNull();
		const [row] = await db
			.select({ id: documents.id, deletedAt: documents.deletedAt })
			.from(documents)
			.where(eq(documents.id, live.id));
		expect(row?.id).toBe(live.id);
		expect(row?.deletedAt).toBeNull();
	});

	it('denies emptyTrash without document.delete_any (NO_CAPABILITY)', async () => {
		const db = getDb();
		const doc = await makeTrashedDoc(db, 'Stays In Trash');
		const member = makeTestActor({ userId: memberId, teamId, capabilities: writeCap });

		await expect(emptyTrash(db, member)).rejects.toMatchObject({
			name: 'AccessDeniedError',
			code: 'NO_CAPABILITY',
		});
		expect(await docExists(db, doc.id)).toBe(true);
	});

	it('emptyTrash with document.delete_any removes only trashed docs of the actor team', async () => {
		const db = getDb();
		// Fresh, isolated team so the team-wide count is deterministic (the shared
		// harness transaction is rolled back per file, not per test).
		const scope = await seedTestTeam('doc-cleanup-empty-' + Date.now(), db);
		const scopeTeam = scope.team.id;
		const scopeUser = scope.user.id;
		const scopeCol = await createCollection(db, {
			name: 'Empty Scope',
			teamId: scopeTeam,
			createdById: scopeUser,
		});

		const mkTrashed = async (title: string) => {
			const d = await createDocument(db, {
				title,
				teamId: scopeTeam,
				createdById: scopeUser,
				collectionId: scopeCol.id,
			});
			await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, d.id));
			return d;
		};
		const trashedA = await mkTrashed('Trash A');
		const trashedB = await mkTrashed('Trash B');
		const live = await createDocument(db, {
			title: 'Live Survivor',
			teamId: scopeTeam,
			createdById: scopeUser,
			collectionId: scopeCol.id,
		});

		// Another team's trashed doc must not be touched (tenant isolation).
		const other = await seedTestTeam('doc-cleanup-other-' + Date.now(), db);
		const otherCol = await createCollection(db, {
			name: 'Other',
			teamId: other.team.id,
			createdById: other.user.id,
		});
		const otherDoc = await createDocument(db, {
			title: 'Other Trash',
			teamId: other.team.id,
			createdById: other.user.id,
			collectionId: otherCol.id,
		});
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, otherDoc.id));

		const owner = makeTestActor({
			userId: scopeUser,
			teamId: scopeTeam,
			capabilities: purgeCaps,
		});
		const count = await emptyTrash(db, owner);

		expect(count).toBe(2);
		expect(await docExists(db, trashedA.id)).toBe(false);
		expect(await docExists(db, trashedB.id)).toBe(false);
		expect(await docExists(db, live.id)).toBe(true);
		// Other team's trash is untouched.
		const otherRows = await db
			.select({ id: documents.id })
			.from(documents)
			.where(and(eq(documents.id, otherDoc.id), eq(documents.teamId, other.team.id)));
		expect(otherRows.length).toBe(1);
	});
});
