import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { hasCollabState, DOCUMENT_IS_COLLABORATIVE } from './collab-state';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { quickCapture, type BrainToolCtx } from '../mcp/brain-tools';
import { createGuardedLegacyBodyService } from '../mcp/body-service';
import { setBrainCollections } from '../services/teams';
import { documents, yjsDocuments } from '../db/schema';
import type { ValidatedApiKey } from '../services/api-keys';
import { loadReach } from '#lib/server/services/api-key-reach.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';

/** Minimal valid Yjs state blob — content is irrelevant, only row existence is. */
const FAKE_STATE = Buffer.from([0]);

function simpleDoc(text: string): Record<string, unknown> {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

describe('hasCollabState (Stage 0 guard helper)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('collab-state-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Guard', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('returns false for a document without a Yjs state row', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'No collab',
			content: simpleDoc('plain'),
		});
		expect(await hasCollabState(db, doc.id)).toBe(false);
	});

	it('returns true once a Yjs state row exists', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Has collab',
			content: simpleDoc('plain'),
		});
		await db.insert(yjsDocuments).values({ documentId: doc.id, state: FAKE_STATE });
		expect(await hasCollabState(db, doc.id)).toBe(true);
	});
});

// E4: the guard must refuse an external body write on a collaborative doc with a
// machine-readable error and leave documents.content untouched — proven here
// through quickCapture (append), one of the guarded external write surfaces.
describe('Stage 0 guard rejects external body writes on collaborative docs', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let inboxId: string;

	const writeKey: ValidatedApiKey = {
		id: 'fake-write-key',
		userId: '',
		teamId: '',
		scopes: ['read', 'write'],
		restrictedMode: false,
		publishedOnly: false,
	};

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('collab-guard-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		writeKey.teamId = teamId;
		writeKey.userId = userId;
		const inbox = await createCollection(db, { name: 'Inbox', teamId, createdById: userId });
		inboxId = inbox.id;
		await setBrainCollections(db, teamId, { inboxCollectionId: inboxId });
	});

	function ctx(db: ReturnType<typeof getDb>): BrainToolCtx {
		const actor = makeTestActor({ userId, teamId });
		return {
			db,
			auth: writeKey,
			actor,
			getReach: () => loadReach(db, actor, writeKey),
			bodyService: createGuardedLegacyBodyService(db),
		};
	}

	it('blocks quick_capture append on a collaborative inbox doc, leaving content untouched', async () => {
		const db = getDb();
		// First capture creates the rolling Inbox doc (no collab state yet).
		const first = await quickCapture(ctx(db), { content: 'first thought' });
		expect(first.ok).toBe(true);
		const inboxDocId = first.ok ? (first.payload.id as string) : '';
		const before = takeFirst(
			await db
				.select({ content: documents.content })
				.from(documents)
				.where(eq(documents.id, inboxDocId))
		);

		// Simulate the doc being opened in the collaborative editor.
		await db.insert(yjsDocuments).values({ documentId: inboxDocId, state: FAKE_STATE });

		// Second capture must now be refused, not silently overwrite the body.
		const blocked = await quickCapture(ctx(db), { content: 'second thought' });
		expect(blocked.ok).toBe(false);
		expect(blocked.ok === false && blocked.code).toBe(DOCUMENT_IS_COLLABORATIVE);

		const after = takeFirst(
			await db
				.select({ content: documents.content })
				.from(documents)
				.where(eq(documents.id, inboxDocId))
		);
		expect(after.content).toEqual(before.content);
	});
});
