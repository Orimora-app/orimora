import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { notifications, pointEvents, users } from '#lib/server/db/schema/index.ts';
import { bus } from '#lib/server/event-bus.ts';
import { seedBadges } from '#lib/server/gamification/gamification-config.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { BodyCommitResult } from './body-commit';
import { publishBodyChanged } from './body-effects';

/** Webhook events for `documentId`; the bus is global, other tests emit on it too. */
const webhooksFor = (emit: { mock: { calls: unknown[][] } }, documentId: string) =>
	emit.mock.calls
		.map(([e]) => e as { type: string; documentId?: string; actorId?: string })
		.filter((e) => e.type === 'document.updated.debounced' && e.documentId === documentId);

const changed = (newMentionUserIds: string[] = []): BodyCommitResult => ({
	status: 'committed',
	changed: true,
	textChanged: true,
	revision: 2,
	newMentionUserIds,
	previousUpdatedAt: new Date(),
});

describe('publishBodyChanged (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('body-effects-' + Date.now(), getDb());
		teamId = seeded.team.id;
		ownerId = seeded.user.id;
		await seedBadges(getDb());
	}, 30_000);

	afterEach(() => vi.restoreAllMocks());

	/** Points have a per-user cooldown: each test needs fresh users. */
	async function teammate(): Promise<string> {
		const [row] = await getDb()
			.insert(users)
			.values({ email: `fx-${crypto.randomUUID()}@example.com`, name: 'Mate', teamId })
			.returning();
		return row!.id;
	}

	const newDoc = () =>
		createDocument(getDb(), { teamId, createdById: ownerId, title: 'Effects' });

	const pointsOf = (userId: string, documentId: string) =>
		getDb()
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(and(eq(pointEvents.userId, userId), eq(pointEvents.entityId, documentId)));

	const mentionsOf = (userId: string, documentId: string) =>
		getDb()
			.select({ id: notifications.id })
			.from(notifications)
			.where(
				and(
					eq(notifications.userId, userId),
					eq(notifications.entityId, documentId),
					eq(notifications.type, 'document_mentioned')
				)
			);

	it('should do nothing for a commit that changed nothing', async () => {
		const created = await newDoc();
		const emit = vi.spyOn(bus, 'emit');

		const awards = await publishBodyChanged(getDb(), {
			documentId: created.id,
			teamId,
			result: { ...changed(), changed: false },
			authorUserIds: [ownerId],
			origin: 'editor',
		});

		expect(awards.size).toBe(0);
		expect(webhooksFor(emit, created.id)).toHaveLength(0);
	});

	it('should award every editor author and fire the webhook once for the main author', async () => {
		const created = await newDoc();
		const [first, last] = [await teammate(), await teammate()];
		const emit = vi.spyOn(bus, 'emit');

		const awards = await publishBodyChanged(getDb(), {
			documentId: created.id,
			teamId,
			result: changed(),
			authorUserIds: [first, last],
			origin: 'editor',
		});

		expect([...awards.keys()].sort()).toEqual([first, last].sort());
		expect(await pointsOf(first, created.id)).not.toHaveLength(0);
		const webhooks = webhooksFor(emit, created.id);
		expect(webhooks).toHaveLength(1);
		expect(webhooks[0]!.actorId).toBe(last);
	});

	it('should give a port change mention pings only: no points, no webhook', async () => {
		const created = await newDoc();
		const [actor, mentioned] = [await teammate(), await teammate()];
		const emit = vi.spyOn(bus, 'emit');

		const awards = await publishBodyChanged(getDb(), {
			documentId: created.id,
			teamId,
			result: changed([mentioned]),
			authorUserIds: [actor],
			origin: 'port',
		});

		expect(awards.size).toBe(0);
		expect(await pointsOf(actor, created.id)).toHaveLength(0);
		expect(webhooksFor(emit, created.id)).toHaveLength(0);
		await expect
			.poll(() => mentionsOf(mentioned, created.id), { timeout: 4000, interval: 25 })
			.toHaveLength(1);
	});

	it('should not ping authors who mention themselves or users of another team', async () => {
		const created = await newDoc();
		const author = await teammate();
		const stranger = (await seedTestTeam('fx-other-' + Date.now(), getDb())).user.id;

		await publishBodyChanged(getDb(), {
			documentId: created.id,
			teamId,
			result: changed([author, stranger]),
			authorUserIds: [author],
			origin: 'port',
		});
		await new Promise((r) => setTimeout(r, 300));

		expect(await mentionsOf(author, created.id)).toHaveLength(0);
		expect(await mentionsOf(stranger, created.id)).toHaveLength(0);
	});
});
