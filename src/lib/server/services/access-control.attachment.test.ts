import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { canReadAttachmentDocument, type AttachmentDocumentTarget } from './access-control';
import { createCollection } from './collections';
import { createApiKey } from './api-keys';
import { apiKeyCollectionScopes } from '$lib/server/db/schema';
import type { ValidatedApiKey } from './api-keys';

/**
 * Read-authorization for attachment bytes (the `/uploads/attachments/...` file
 * endpoint), covering BOTH caller kinds. The folder-share-token path must enforce
 * scope + publishedOnly + the key's access map — never the owner-true cookie model
 * (that would defeat publishedOnly and leak draft/out-of-scope images: IDOR).
 */
describe('canReadAttachmentDocument', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let scopedCollectionId: string;
	let otherCollectionId: string;
	/** A real api_keys row id so the FK on api_key_collection_scopes holds. */
	let restrictedKeyId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('att-acl-' + Date.now(), db);
		teamId = seed.team.id;
		userId = seed.user.id;

		scopedCollectionId = (
			await createCollection(db, { name: 'Scoped', teamId, createdById: userId })
		).id;
		otherCollectionId = (
			await createCollection(db, { name: 'Other', teamId, createdById: userId })
		).id;

		const key = await createApiKey(db, userId, teamId, 'Folder share', ['read']);
		restrictedKeyId = key.id;
		await db.insert(apiKeyCollectionScopes).values({
			apiKeyId: restrictedKeyId,
			collectionId: scopedCollectionId,
			access: 'read',
		});
	});

	function docTarget(
		collectionId: string | null,
		opts: { published?: boolean; createdById?: string | null } = {}
	): AttachmentDocumentTarget {
		return {
			id: '00000000-0000-4000-8000-0000000000aa',
			collectionId,
			createdById: opts.createdById ?? userId,
			publishedAt: opts.published ? new Date() : null,
		};
	}

	const cookie = () => ({ user: { userId, teamId, isSystemAdmin: false } });

	function token(over: Partial<ValidatedApiKey>) {
		const apiKey: ValidatedApiKey = {
			id: restrictedKeyId,
			userId,
			teamId,
			scopes: ['read'],
			restrictedMode: true,
			publishedOnly: true,
			...over,
		};
		return { user: { userId, teamId, isSystemAdmin: false }, apiKey };
	}
	const restrictedToken = (publishedOnly: boolean) => token({ publishedOnly });

	// ── Cookie sessions (unchanged behaviour) ──────────────────────────────────

	it('cookie: a dangling attachment (no owning doc) stays team-readable', async () => {
		expect(await canReadAttachmentDocument(getDb(), cookie(), null)).toBe(true);
	});

	it('cookie: the document owner can read', async () => {
		const doc = docTarget(otherCollectionId, { createdById: userId });
		expect(await canReadAttachmentDocument(getDb(), cookie(), doc)).toBe(true);
	});

	// ── Folder-share / API-key token ───────────────────────────────────────────

	it('token without the read scope is denied', async () => {
		const actor = token({ scopes: [] });
		expect(
			await canReadAttachmentDocument(
				getDb(),
				actor,
				docTarget(scopedCollectionId, { published: true })
			)
		).toBe(false);
	});

	it('token is denied a dangling attachment (no owning doc)', async () => {
		expect(await canReadAttachmentDocument(getDb(), restrictedToken(true), null)).toBe(false);
	});

	it('publishedOnly token is denied an unpublished document', async () => {
		const doc = docTarget(scopedCollectionId, { published: false });
		expect(await canReadAttachmentDocument(getDb(), restrictedToken(true), doc)).toBe(false);
	});

	it('token reads a published document in a scoped collection', async () => {
		const doc = docTarget(scopedCollectionId, { published: true });
		expect(await canReadAttachmentDocument(getDb(), restrictedToken(true), doc)).toBe(true);
	});

	it('token is denied a document in a collection outside its scope', async () => {
		const doc = docTarget(otherCollectionId, { published: true });
		expect(await canReadAttachmentDocument(getDb(), restrictedToken(true), doc)).toBe(false);
	});

	it('restricted token is denied a document with no collection', async () => {
		const doc = docTarget(null, { published: true });
		expect(await canReadAttachmentDocument(getDb(), restrictedToken(true), doc)).toBe(false);
	});

	it('unrestricted token reads any published document (mirrors v1 full key)', async () => {
		const actor = token({ restrictedMode: false });
		const doc = docTarget(otherCollectionId, { published: true });
		expect(await canReadAttachmentDocument(getDb(), actor, doc)).toBe(true);
	});
});
