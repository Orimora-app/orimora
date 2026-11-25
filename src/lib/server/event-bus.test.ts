import { describe, it, expect, vi } from 'vitest';
import { createBus, type AppEvent, type Subscriber } from './event-bus';
import { logger } from '#lib/server/logger.ts';

// Minimal DB stub — EventBus only passes db through to subscribers
const db = {} as Parameters<Subscriber>[0]['db'];

const baseEvent = {
	db,
	teamId: 'team-1',
	actorId: 'user-1',
	modelId: 'model-1',
	model: { id: 'model-1' },
} as const;

describe('EventBus', () => {
	describe('createBus', () => {
		it('creates an isolated bus instance', () => {
			const a = createBus();
			const b = createBus();
			const spy = vi.fn();
			a.registerSubscriber('test', spy);
			b.emit({ type: 'document.created', ...baseEvent });
			expect(spy).not.toHaveBeenCalled();
		});
	});

	describe('emit + registerSubscriber', () => {
		it('delivers emitted events to registered subscribers', async () => {
			const bus = createBus();
			const received: AppEvent[] = [];
			bus.registerSubscriber('test', (e) => {
				received.push(e);
			});

			bus.emit({ type: 'document.created', ...baseEvent });
			await vi.waitFor(() => expect(received).toHaveLength(1));
			expect(received[0]!.type).toBe('document.created');
		});

		it('delivers events to multiple subscribers independently', async () => {
			const bus = createBus();
			const spyA = vi.fn();
			const spyB = vi.fn();
			bus.registerSubscriber('a', spyA);
			bus.registerSubscriber('b', spyB);

			bus.emit({ type: 'collection.deleted', ...baseEvent });
			await vi.waitFor(() => {
				expect(spyA).toHaveBeenCalledOnce();
				expect(spyB).toHaveBeenCalledOnce();
			});
		});

		it('re-registration with same name replaces the subscriber (HMR-safe)', async () => {
			const bus = createBus();
			const spyOld = vi.fn();
			const spyNew = vi.fn();
			bus.registerSubscriber('webhook', spyOld);
			bus.registerSubscriber('webhook', spyNew);

			bus.emit({ type: 'document.deleted', ...baseEvent });
			await vi.waitFor(() => expect(spyNew).toHaveBeenCalledOnce());
			expect(spyOld).not.toHaveBeenCalled();
		});
	});

	describe('unregisterSubscriber', () => {
		it('stops delivering events after unregistration', async () => {
			const bus = createBus();
			const spy = vi.fn();
			bus.registerSubscriber('test', spy);
			bus.unregisterSubscriber('test');

			bus.emit({ type: 'document.created', ...baseEvent });
			await new Promise((r) => setTimeout(r, 20));
			expect(spy).not.toHaveBeenCalled();
		});
	});

	describe('error isolation', () => {
		it('a throwing subscriber does not prevent other subscribers from running', async () => {
			const bus = createBus();
			const throwing: Subscriber = () => {
				throw new Error('boom');
			};
			const safe = vi.fn();

			bus.registerSubscriber('throwing', throwing);
			bus.registerSubscriber('safe', safe);

			bus.emit({ type: 'document.published', ...baseEvent });
			await vi.waitFor(() => expect(safe).toHaveBeenCalledOnce());
		});

		it('a rejecting async subscriber does not prevent others from running', async () => {
			const bus = createBus();
			const rejecting: Subscriber = async () => {
				throw new Error('async boom');
			};
			const safe = vi.fn();

			bus.registerSubscriber('rejecting', rejecting);
			bus.registerSubscriber('safe', safe);

			bus.emit({ type: 'collection.created', ...baseEvent });
			await vi.waitFor(() => expect(safe).toHaveBeenCalledOnce());
		});
	});

	describe('empty registry (fail-loud, E-1)', () => {
		it('warns ONCE when emitting into a bus with no subscribers (silent-loss guard)', () => {
			const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
			try {
				const bus = createBus();
				bus.emit({ type: 'document.created', ...baseEvent });
				bus.emit({ type: 'document.deleted', ...baseEvent });
				expect(warn).toHaveBeenCalledTimes(1);
				expect(String(warn.mock.calls[0]![0])).toMatch(/no subscribers/i);
			} finally {
				warn.mockRestore();
			}
		});

		it('does NOT warn when at least one subscriber is registered', () => {
			const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
			try {
				const bus = createBus();
				bus.registerSubscriber('x', vi.fn());
				bus.emit({ type: 'document.created', ...baseEvent });
				expect(warn).not.toHaveBeenCalled();
			} finally {
				warn.mockRestore();
			}
		});
	});

	describe('debounced document event', () => {
		it('delivers document.updated.debounced events correctly', async () => {
			const bus = createBus();
			const received: AppEvent[] = [];
			bus.registerSubscriber('test', (e) => {
				received.push(e);
			});

			bus.emit({
				type: 'document.updated.debounced',
				db,
				teamId: 'team-1',
				actorId: 'user-1',
				documentId: 'doc-42',
			});

			await vi.waitFor(() => expect(received).toHaveLength(1));
			const event = received[0]!;
			expect(event.type).toBe('document.updated.debounced');
			if (event.type === 'document.updated.debounced') {
				expect(event.documentId).toBe('doc-42');
			}
		});
	});
});
