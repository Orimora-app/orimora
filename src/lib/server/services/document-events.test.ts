/**
 * A3-H-21 — canonical document write-event emitters.
 *
 * Verifies the shared helpers fire the right bus events (so every write surface
 * — routes AND MCP — drives webhooks/publishing identically) and that the
 * create helper applies the real-title guard.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { bus, type AppEvent } from '#lib/server/event-bus.ts';
import { emitDocumentCreated, emitDocumentContentUpdated } from './document-events';

const DB_STUB = {} as AppEvent['db'];

function fakeDoc(overrides: Partial<Parameters<typeof emitDocumentCreated>[3]> = {}) {
	return {
		id: 'doc-1',
		title: 'Real Title',
		emoji: null,
		text: 'body',
		collectionId: null,
		parentDocumentId: null,
		teamId: 'team-1',
		createdById: 'user-1',
		lastModifiedById: 'user-1',
		publishedAt: null,
		archivedAt: null,
		createdAt: new Date('2026-01-01T00:00:00Z'),
		updatedAt: new Date('2026-01-01T00:00:00Z'),
		revision: 1,
		fullWidth: false,
		...overrides,
	};
}

describe('document-events helpers (A3-H-21)', () => {
	let captured: AppEvent[];

	beforeEach(() => {
		captured = [];
		bus.registerSubscriber('test-capture', (e) => {
			captured.push(e);
		});
	});

	afterEach(() => {
		bus.unregisterSubscriber('test-capture');
	});

	it('emitDocumentCreated fires document.created with the webhook model', async () => {
		emitDocumentCreated(DB_STUB, 'team-1', 'user-1', fakeDoc());
		await Promise.resolve();
		const ev = captured.find((e) => e.type === 'document.created');
		expect(ev).toBeDefined();
		expect(ev).toMatchObject({ type: 'document.created', teamId: 'team-1', actorId: 'user-1' });
		// modelId + a built model are present (the publishing/webhook subscribers need them).
		expect((ev as Extract<AppEvent, { type: 'document.created' }>).modelId).toBe('doc-1');
		expect((ev as Extract<AppEvent, { type: 'document.created' }>).model).toMatchObject({
			id: 'doc-1',
			title: 'Real Title',
		});
	});

	it('emitDocumentCreated SKIPS an empty-title draft (content arrives later)', async () => {
		emitDocumentCreated(DB_STUB, 'team-1', 'user-1', fakeDoc({ title: '   ' }));
		await Promise.resolve();
		expect(captured.some((e) => e.type === 'document.created')).toBe(false);
	});

	it('emitDocumentContentUpdated fires the debounced update event', async () => {
		emitDocumentContentUpdated(DB_STUB, 'team-1', 'user-1', 'doc-9');
		await Promise.resolve();
		const ev = captured.find((e) => e.type === 'document.updated.debounced');
		expect(ev).toBeDefined();
		expect(ev).toMatchObject({
			type: 'document.updated.debounced',
			teamId: 'team-1',
			actorId: 'user-1',
			documentId: 'doc-9',
		});
	});
});
