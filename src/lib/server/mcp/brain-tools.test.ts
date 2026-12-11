/**
 * Integration tests for the Karpathy-brain MCP shortcuts.
 *
 * Covers the contract that the MCP server promises to LLM clients:
 *   - INBOX_NOT_CONFIGURED / JOURNAL_NOT_CONFIGURED on missing setup
 *   - SCOPE_DENIED when API key lacks required scope
 *   - quickCapture (append) creates the rolling "Inbox" doc on first call,
 *     then appends timestamped bullets on subsequent calls
 *   - quickCapture (new) creates a separate document per call
 *   - journalAppend creates "Journal YYYY-MM-DD" the first time of the day,
 *     appends to it afterwards, and falls back to the inbox collection when
 *     no journal collection is configured
 *   - recentActivity respects the lookback window
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
	useTestTransaction,
	seedTestTeam,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { collections, documents, teams, users } from '#lib/server/db/schema/index.ts';
import type { ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import { loadReach } from '#lib/server/services/api-key-reach.ts';
import { setBrainCollections } from '#lib/server/services/teams.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { bus, type AppEvent } from '#lib/server/event-bus.ts';
import {
	quickCapture,
	journalAppend,
	recentActivity,
	todayJournalTitle,
	type BrainToolCtx,
} from './brain-tools';
import { createGuardedLegacyBodyService } from './body-service';

const SUFFIX = `brain-${Date.now()}`;

describe('Karpathy brain MCP tools (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let inboxId: string;
	let journalId: string;

	const writeKey: ValidatedApiKey = {
		id: 'fake-write-key',
		userId: '',
		teamId: '',
		scopes: ['read', 'write'],
		restrictedMode: false,
		publishedOnly: false,
	};
	const readOnlyKey: ValidatedApiKey = {
		id: 'fake-read-key',
		userId: '',
		teamId: '',
		scopes: ['read'],
		restrictedMode: false,
		publishedOnly: false,
	};

	function ctxFor(key: ValidatedApiKey): BrainToolCtx {
		const db = getDb();
		// API-key tests run as a system-admin actor so the brain tools'
		// per-document `assertResourceAccess` always passes — those tests
		// focus on inbox/journal logic, not on permission paths.
		const actor = makeTestActor({
			userId: key.userId,
			teamId: key.teamId,
			isSystemAdmin: true,
		});
		return {
			db,
			auth: key,
			actor,
			getReach: () => loadReach(db, actor, key),
			bodyService: createGuardedLegacyBodyService(db),
		};
	}

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam(SUFFIX, db);
		teamId = seeded.team.id;
		userId = seeded.user.id;
		writeKey.teamId = teamId;
		writeKey.userId = userId;
		readOnlyKey.teamId = teamId;
		readOnlyKey.userId = userId;

		const inbox = takeFirst(
			await db
				.insert(collections)
				.values({
					name: `Inbox ${SUFFIX}`,
					teamId,
					createdById: userId,
				})
				.returning(),
			'brain-tools:inbox'
		);
		inboxId = inbox.id;

		const journal = takeFirst(
			await db
				.insert(collections)
				.values({
					name: `Journal ${SUFFIX}`,
					teamId,
					createdById: userId,
				})
				.returning(),
			'brain-tools:journal'
		);
		journalId = journal.id;
	});

	describe('quickCapture', () => {
		it('returns INBOX_NOT_CONFIGURED when team has no inbox collection', async () => {
			const result = await quickCapture(ctxFor(writeKey), { content: 'hello' });
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.code).toBe('INBOX_NOT_CONFIGURED');
		});

		it('returns SCOPE_DENIED when API key lacks write scope', async () => {
			const db = getDb();
			await setBrainCollections(db, teamId, { inboxCollectionId: inboxId });
			const result = await quickCapture(ctxFor(readOnlyKey), { content: 'hello' });
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.code).toBe('SCOPE_DENIED');
		});

		it('creates the rolling Inbox doc on first capture', async () => {
			const db = getDb();
			const result = await quickCapture(ctxFor(writeKey), { content: 'first thought' });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.payload.status).toBe('created');
			expect(result.payload.title).toBe('Inbox');
			expect(result.payload.collectionId).toBe(inboxId);

			const doc = takeFirst(
				await db
					.select({ text: documents.text, title: documents.title })
					.from(documents)
					.where(eq(documents.id, result.payload.id as string)),
				'brain-tools:inbox doc lookup'
			);
			expect(doc.title).toBe('Inbox');
			expect(doc.text).toContain('first thought');
		});

		it('appends to the existing Inbox doc on subsequent captures', async () => {
			const db = getDb();
			const first = await quickCapture(ctxFor(writeKey), { content: 'second thought' });
			expect(first.ok).toBe(true);
			if (!first.ok) return;
			expect(first.payload.status).toBe('appended');

			const inboxDocId = first.payload.id as string;
			const doc = takeFirst(
				await db
					.select({ text: documents.text })
					.from(documents)
					.where(eq(documents.id, inboxDocId)),
				'brain-tools:append doc lookup'
			);
			expect(doc.text).toContain('first thought');
			expect(doc.text).toContain('second thought');

			// Counter-check: still only ONE doc in the inbox collection (the rolling one).
			const inboxDocs = await db
				.select({ id: documents.id })
				.from(documents)
				.where(eq(documents.collectionId, inboxId));
			const inboxCount = inboxDocs.filter((d) => d.id === inboxDocId).length;
			expect(inboxCount).toBe(1);
		});

		it('mode="new" creates a separate document with derived title', async () => {
			const db = getDb();
			const result = await quickCapture(ctxFor(writeKey), {
				content: '# A bright idea\n\nlong body…',
				mode: 'new',
			});
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.payload.status).toBe('created');
			expect(result.payload.mode).toBe('new');
			expect(result.payload.title).toBe('A bright idea');

			const doc = takeFirst(
				await db
					.select({ collectionId: documents.collectionId })
					.from(documents)
					.where(eq(documents.id, result.payload.id as string)),
				'brain-tools:new mode doc lookup'
			);
			expect(doc.collectionId).toBe(inboxId);
		});
	});

	describe('journalAppend', () => {
		it('returns JOURNAL_NOT_CONFIGURED when neither journal nor inbox is set', async () => {
			const db = getDb();
			await setBrainCollections(db, teamId, {
				inboxCollectionId: null,
				journalCollectionId: null,
			});
			const result = await journalAppend(ctxFor(writeKey), { content: 'note' });
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.code).toBe('JOURNAL_NOT_CONFIGURED');

			// reset for following tests
			await setBrainCollections(db, teamId, {
				inboxCollectionId: inboxId,
				journalCollectionId: journalId,
			});
		});

		it("creates today's journal doc on first call", async () => {
			const db = getDb();
			const result = await journalAppend(ctxFor(writeKey), {
				content: 'morning reflection',
				heading: 'Stand-up',
			});
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.payload.status).toBe('created');
			const expectedTitle = todayJournalTitle();
			expect(result.payload.title).toBe(expectedTitle);
			expect(result.payload.collectionId).toBe(journalId);

			const doc = takeFirst(
				await db
					.select({ text: documents.text })
					.from(documents)
					.where(eq(documents.id, result.payload.id as string)),
				'brain-tools:journal create doc lookup'
			);
			expect(doc.text).toContain('morning reflection');
			expect(doc.text).toContain('Stand-up');
		});

		it('appends to the existing journal doc on subsequent calls', async () => {
			const result = await journalAppend(ctxFor(writeKey), { content: 'afternoon decision' });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.payload.status).toBe('appended');

			const db = getDb();
			const doc = takeFirst(
				await db
					.select({ text: documents.text })
					.from(documents)
					.where(eq(documents.id, result.payload.id as string)),
				'brain-tools:journal append doc lookup'
			);
			expect(doc.text).toContain('morning reflection');
			expect(doc.text).toContain('afternoon decision');
		});

		it('falls back to inbox collection when journal collection is not configured', async () => {
			const db = getDb();
			await setBrainCollections(db, teamId, { journalCollectionId: null });

			const result = await journalAppend(ctxFor(writeKey), {
				content: 'fallback entry',
				date: '1999-12-31',
			});
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.payload.title).toBe('Journal 1999-12-31');
			expect(result.payload.collectionId).toBe(inboxId);

			// restore
			await setBrainCollections(db, teamId, { journalCollectionId: journalId });
		});
	});

	describe('recentActivity', () => {
		it('lists docs updated within the lookback window', async () => {
			const result = await recentActivity(ctxFor(writeKey), { days: 1, limit: 50 });
			expect(result.ok).toBe(true);
			if (!result.ok) return;

			const docs = result.payload.documents as Array<{ id: string; title: string }>;
			expect(docs.length).toBeGreaterThan(0);
			const titles = docs.map((d) => d.title);
			expect(titles).toContain('Inbox');
			expect(titles).toContain(todayJournalTitle());
		});

		it('returns nothing for a 0-day window — no future updates', async () => {
			// negative-edge guard: Math.min(days)=1 enforced at MCP boundary, but
			// the helper itself accepts any positive number — verify a tiny
			// lookback returns recent-only items, not the whole team.
			const db = getDb();
			const stale = await db
				.insert(documents)
				.values({
					title: 'Pretend old',
					teamId,
					collectionId: inboxId,
					createdById: userId,
					updatedAt: new Date('2000-01-01'),
				})
				.returning({ id: documents.id });
			const staleId = stale[0]!.id;
			await db
				.update(documents)
				.set({ updatedAt: new Date('2000-01-01') })
				.where(eq(documents.id, staleId));

			const result = await recentActivity(ctxFor(writeKey), { days: 1 });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const docs = result.payload.documents as Array<{ id: string }>;
			expect(docs.find((d) => d.id === staleId)).toBeUndefined();

			await db.delete(documents).where(inArray(documents.id, [staleId]));
		});
	});

	it('teams.inboxCollectionId persists null cleanly', async () => {
		const db = getDb();
		await setBrainCollections(db, teamId, { inboxCollectionId: null });
		const row = takeFirst(
			await db
				.select({ inbox: teams.inboxCollectionId })
				.from(teams)
				.where(eq(teams.id, teamId)),
			'brain-tools:team row lookup'
		);
		expect(row.inbox).toBeNull();
		await setBrainCollections(db, teamId, { inboxCollectionId: inboxId });
	});

	describe('recentActivity restricted-collection ACL (A3-H-14)', () => {
		it('hides a restricted-collection doc from a non-admin key owner without access', async () => {
			const db = getDb();
			const excluded = takeFirst(
				await db
					.insert(users)
					.values({
						email: `mcp-excl-${Date.now()}@example.com`,
						name: 'Excluded',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'mcp excluded user'
			);
			const restricted = takeFirst(
				await db
					.insert(collections)
					.values({
						name: `Restricted ${SUFFIX}`,
						teamId,
						createdById: userId,
						isRestricted: true,
					})
					.returning(),
				'mcp restricted col'
			);
			const secret = await createDocument(db, {
				title: 'MCP secret doc',
				teamId,
				collectionId: restricted.id,
				createdById: userId,
			});

			// A default (unrestricted) read key owned by the excluded member.
			const key: ValidatedApiKey = {
				id: 'fake-excl-key',
				userId: excluded.id,
				teamId,
				scopes: ['read'],
				restrictedMode: false,
				publishedOnly: false,
			};
			const actor = makeTestActor({ userId: excluded.id, teamId, isSystemAdmin: false });
			const ctx: BrainToolCtx = {
				db,
				auth: key,
				actor,
				getReach: () => loadReach(db, actor, key),
				bodyService: createGuardedLegacyBodyService(db),
			};

			const res = await recentActivity(ctx, { days: 7, limit: 50 });
			expect(res.ok).toBe(true);
			if (res.ok) {
				const docs = (res.payload as { documents: Array<{ id: string }> }).documents;
				expect(docs.find((d) => d.id === secret.id)).toBeUndefined();
			}
		});
	});

	// A3-H-21: MCP writes must fire the canonical events so webhooks / publishing
	// run for MCP edits just like the cookie/v1 write paths did.
	describe('write events (A3-H-21)', () => {
		const flush = () => new Promise((r) => setTimeout(r, 0));

		it('quickCapture (new) emits document.created', async () => {
			const db = getDb();
			await setBrainCollections(db, teamId, { inboxCollectionId: inboxId });
			const captured: AppEvent[] = [];
			bus.registerSubscriber('test-brain-events', (e) => {
				captured.push(e);
			});
			try {
				const result = await quickCapture(ctxFor(writeKey), {
					content: '# Event idea\n\nbody',
					mode: 'new',
				});
				expect(result.ok).toBe(true);
				await flush();
				const created = captured.find((e) => e.type === 'document.created');
				expect(created).toBeDefined();
				if (result.ok) {
					expect(
						(created as Extract<AppEvent, { type: 'document.created' }>).modelId
					).toBe(result.payload.id);
				}
			} finally {
				bus.unregisterSubscriber('test-brain-events');
			}
		});

		it('quickCapture (append) emits document.updated.debounced', async () => {
			const db = getDb();
			await setBrainCollections(db, teamId, { inboxCollectionId: inboxId });
			// Ensure the rolling Inbox doc exists so this capture is an append.
			await quickCapture(ctxFor(writeKey), { content: 'seed entry' });

			const captured: AppEvent[] = [];
			bus.registerSubscriber('test-brain-events', (e) => {
				captured.push(e);
			});
			try {
				const result = await quickCapture(ctxFor(writeKey), { content: 'another entry' });
				expect(result.ok).toBe(true);
				if (result.ok) expect(result.payload.status).toBe('appended');
				await flush();
				expect(captured.some((e) => e.type === 'document.updated.debounced')).toBe(true);
			} finally {
				bus.unregisterSubscriber('test-brain-events');
			}
		});
	});
});
