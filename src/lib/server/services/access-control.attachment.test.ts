import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { canReadAttachment } from './access-control';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { createApiKey } from './api-keys';
import { apiKeyCollectionScopes, documents } from '#lib/server/db/schema/index.ts';
import type { ValidatedApiKey } from './api-keys';

/**
 * Read-authorization for attachment bytes (`/uploads/attachments/...`).
 *
 * The folder-share-token path is CONTENT-based: it must grant access iff the URL
 * is referenced by a document the token may read (published + in scope) — NOT via
 * attachments.documentId, which is null/stale for AI images, deletes and cross-doc
 * reuse. It must never use the owner-true cookie model (that would defeat
 * publishedOnly and leak draft/out-of-scope images: IDOR).
 */
describe('canReadAttachment', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let scopedCollectionId: string;
	let otherCollectionId: string;
	let restrictedKeyId: string;

	// Distinct URLs per scenario so seeded docs don't satisfy each other's checks.
	let urlPublishedScoped: string;
	let urlDraftScoped: string;
	let urlPublishedOther: string;
	const urlUnreferenced = '/uploads/attachments/team/never-referenced.png';

	async function mkDoc(collectionId: string, src: string, published: boolean): Promise<void> {
		const doc = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Doc ' + src,
			content: { type: 'doc', content: [{ type: 'image', attrs: { src } }] },
		});
		if (published) {
			await getDb()
				.update(documents)
				.set({ publishedAt: new Date() })
				.where(eq(documents.id, doc.id));
		}
	}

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

		urlPublishedScoped = `/uploads/attachments/${teamId}/pub-scoped.png`;
		urlDraftScoped = `/uploads/attachments/${teamId}/draft-scoped.png`;
		urlPublishedOther = `/uploads/attachments/${teamId}/pub-other.png`;

		await mkDoc(scopedCollectionId, urlPublishedScoped, true);
		await mkDoc(scopedCollectionId, urlDraftScoped, false);
		await mkDoc(otherCollectionId, urlPublishedOther, true);

		const key = await createApiKey(db, userId, teamId, 'Folder share', ['read']);
		restrictedKeyId = key.id;
		await db.insert(apiKeyCollectionScopes).values({
			apiKeyId: restrictedKeyId,
			collectionId: scopedCollectionId,
			access: 'read',
		});
	});

	function token(over: Partial<ValidatedApiKey> = {}) {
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
	const cookie = () => ({ user: { userId, teamId, isSystemAdmin: false } });
	const target = (urlPath: string) => ({ teamId, urlPath, ownerDoc: null });

	// ── Folder-share / API-key token (content-based) ────────────────────────────

	it('grants a URL referenced by a published document in a scoped collection', async () => {
		expect(await canReadAttachment(getDb(), token(), target(urlPublishedScoped))).toBe(true);
	});

	it('denies a URL referenced only by an unpublished document (publishedOnly)', async () => {
		expect(await canReadAttachment(getDb(), token(), target(urlDraftScoped))).toBe(false);
	});

	it('denies a URL referenced only by a document outside the token scope', async () => {
		expect(await canReadAttachment(getDb(), token(), target(urlPublishedOther))).toBe(false);
	});

	it('denies a URL no document references', async () => {
		expect(await canReadAttachment(getDb(), token(), target(urlUnreferenced))).toBe(false);
	});

	it('denies a token without the read scope', async () => {
		expect(
			await canReadAttachment(getDb(), token({ scopes: [] }), target(urlPublishedScoped))
		).toBe(false);
	});

	it('an unrestricted token reads any published reference (mirrors v1 full key)', async () => {
		expect(
			await canReadAttachment(
				getDb(),
				token({ restrictedMode: false }),
				target(urlPublishedOther)
			)
		).toBe(true);
	});

	// ── Cookie sessions (unchanged: linked-document model) ──────────────────────

	it('cookie: a dangling attachment (no linked document) stays team-readable', async () => {
		expect(await canReadAttachment(getDb(), cookie(), target(urlPublishedScoped))).toBe(true);
	});

	it('cookie: the linked document owner can read', async () => {
		const ownerDoc = {
			id: '00000000-0000-4000-8000-0000000000aa',
			collectionId: otherCollectionId,
			createdById: userId,
			publishedAt: null,
		};
		expect(
			await canReadAttachment(getDb(), cookie(), {
				teamId,
				urlPath: urlPublishedOther,
				ownerDoc,
			})
		).toBe(true);
	});
});
