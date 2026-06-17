import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addSseHeartbeat } from './sse-heartbeat';

const HEARTBEAT_FRAME = ':heartbeat\n\n';
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

function makeSseResponse(body: ReadableStream<Uint8Array> | null, headers: HeadersInit = {}) {
	const merged = new Headers({ 'content-type': 'text/event-stream', ...headers });
	return new Response(body, { status: 200, headers: merged });
}

function controlledStream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c;
		},
	});
	return { stream, controller };
}

async function readAllAsText(stream: ReadableStream<Uint8Array>): Promise<string> {
	const reader = stream.getReader();
	let acc = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) return acc;
		acc += DECODER.decode(value, { stream: true });
	}
}

describe('addSseHeartbeat', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('passes through non-SSE responses unchanged (JSON happy path)', () => {
		const json = new Response('{"ok":true}', {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
		const wrapped = addSseHeartbeat(json);
		expect(wrapped).toBe(json);
	});

	it('passes through SSE responses without a body unchanged', () => {
		const empty = makeSseResponse(null);
		const wrapped = addSseHeartbeat(empty);
		expect(wrapped).toBe(empty);
	});

	it('matches text/event-stream content-type case-insensitively', () => {
		const { stream } = controlledStream();
		const upperCase = makeSseResponse(stream, { 'content-type': 'TEXT/EVENT-STREAM' });
		const wrapped = addSseHeartbeat(upperCase, { intervalMs: 100 });
		expect(wrapped).not.toBe(upperCase);
		expect(wrapped.body).not.toBe(stream);
	});

	it('forwards original event bytes unchanged', async () => {
		const { stream, controller } = controlledStream();
		const upstream = makeSseResponse(stream);
		const wrapped = addSseHeartbeat(upstream, { intervalMs: 60_000 });

		const readPromise = readAllAsText(wrapped.body!);
		controller.enqueue(ENCODER.encode('event: ping\ndata: 1\n\n'));
		controller.enqueue(ENCODER.encode('event: pong\ndata: 2\n\n'));
		controller.close();

		const text = await readPromise;
		expect(text).toContain('event: ping');
		expect(text).toContain('event: pong');
		expect(text).not.toContain(HEARTBEAT_FRAME);
	});

	it('injects a heartbeat comment after the configured interval', async () => {
		const { stream, controller } = controlledStream();
		const upstream = makeSseResponse(stream);
		const wrapped = addSseHeartbeat(upstream, { intervalMs: 100 });

		const reader = wrapped.body!.getReader();
		const firstRead = reader.read();
		await vi.advanceTimersByTimeAsync(100);
		const { value } = await firstRead;
		expect(DECODER.decode(value)).toBe(HEARTBEAT_FRAME);

		controller.close();
		await reader.read();
	});

	it('fires multiple heartbeats while the stream is idle', async () => {
		const { stream, controller } = controlledStream();
		const wrapped = addSseHeartbeat(makeSseResponse(stream), { intervalMs: 50 });

		const reader = wrapped.body!.getReader();
		const collected: string[] = [];
		const pump = (async () => {
			while (true) {
				const { done, value } = await reader.read();
				if (done) return;
				collected.push(DECODER.decode(value));
			}
		})();

		await vi.advanceTimersByTimeAsync(50);
		await vi.advanceTimersByTimeAsync(50);
		await vi.advanceTimersByTimeAsync(50);

		controller.close();
		await pump;

		const heartbeats = collected.filter((chunk) => chunk === HEARTBEAT_FRAME);
		expect(heartbeats.length).toBeGreaterThanOrEqual(3);
	});

	it('clears the heartbeat timer when the upstream body closes', async () => {
		const { stream, controller } = controlledStream();
		const wrapped = addSseHeartbeat(makeSseResponse(stream), { intervalMs: 50 });

		const pump = readAllAsText(wrapped.body!);
		controller.enqueue(ENCODER.encode('event: done\n\n'));
		controller.close();
		await pump;

		await vi.advanceTimersByTimeAsync(500);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('clears the heartbeat timer and cancels upstream when consumer cancels', async () => {
		const cancelSpy = vi.fn();
		const stream = new ReadableStream<Uint8Array>({
			start() {},
			cancel(reason) {
				cancelSpy(reason);
			},
		});
		const wrapped = addSseHeartbeat(makeSseResponse(stream), { intervalMs: 50 });

		const reader = wrapped.body!.getReader();
		await reader.cancel('consumer-disconnect');

		expect(cancelSpy).toHaveBeenCalledWith('consumer-disconnect');

		await vi.advanceTimersByTimeAsync(500);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('propagates upstream errors and cleans up the timer', async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				queueMicrotask(() => controller.error(new Error('upstream-boom')));
			},
		});
		const wrapped = addSseHeartbeat(makeSseResponse(stream), { intervalMs: 50 });

		const reader = wrapped.body!.getReader();
		await expect(reader.read()).rejects.toThrow('upstream-boom');

		await vi.advanceTimersByTimeAsync(500);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('preserves response status, statusText and headers on wrapped response', () => {
		const { stream } = controlledStream();
		const upstream = new Response(stream, {
			status: 200,
			statusText: 'OK',
			headers: {
				'content-type': 'text/event-stream',
				'cache-control': 'no-cache',
				'x-custom-header': 'orimora-mcp',
			},
		});
		const wrapped = addSseHeartbeat(upstream, { intervalMs: 100 });

		expect(wrapped.status).toBe(200);
		expect(wrapped.statusText).toBe('OK');
		expect(wrapped.headers.get('content-type')).toBe('text/event-stream');
		expect(wrapped.headers.get('cache-control')).toBe('no-cache');
		expect(wrapped.headers.get('x-custom-header')).toBe('orimora-mcp');
	});
});
