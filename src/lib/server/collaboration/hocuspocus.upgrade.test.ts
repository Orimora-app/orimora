import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const isAllowedOriginMock = vi.fn<(origin: string | null | undefined) => boolean>();

vi.mock('../utils/origin', () => ({
	isAllowedOrigin: (origin: string | null | undefined) => isAllowedOriginMock(origin),
}));

import { handleCollabUpgrade } from './hocuspocus';

interface MockSocket {
	writable: boolean;
	written: string[];
	destroyed: boolean;
	write: (chunk: string) => boolean;
	destroy: () => void;
}

function makeSocket(opts: { writable?: boolean } = {}): MockSocket & Duplex {
	const socket: MockSocket = {
		writable: opts.writable ?? true,
		written: [],
		destroyed: false,
		write(chunk: string) {
			this.written.push(chunk);
			return true;
		},
		destroy() {
			this.destroyed = true;
			this.writable = false;
		},
	};
	return socket as unknown as MockSocket & Duplex;
}

function makeRequest(headers: Record<string, string | undefined>): IncomingMessage {
	return {
		url: '/collab/doc-id-123',
		headers,
	} as unknown as IncomingMessage;
}

describe('handleCollabUpgrade — Origin allowlist (CSWSH defense, F-07-002)', () => {
	beforeEach(() => {
		isAllowedOriginMock.mockReset();
	});

	it('rejects upgrade when Origin is missing → 403', () => {
		isAllowedOriginMock.mockReturnValue(false);
		const socket = makeSocket();
		const request = makeRequest({ origin: undefined });
		const head = Buffer.alloc(0);

		handleCollabUpgrade(request, socket, head);

		expect(isAllowedOriginMock).toHaveBeenCalledWith(undefined);
		expect((socket as unknown as MockSocket).destroyed).toBe(true);
		expect((socket as unknown as MockSocket).written.join('')).toMatch(
			/^HTTP\/1\.1 403 Forbidden\r\n/
		);
		expect((socket as unknown as MockSocket).written.join('')).toMatch(/Connection: close/);
	});

	it('rejects upgrade when Origin is in disallowed cross-site Origin → 403', () => {
		isAllowedOriginMock.mockReturnValue(false);
		const socket = makeSocket();
		const request = makeRequest({ origin: 'https://evil.example' });
		const head = Buffer.alloc(0);

		handleCollabUpgrade(request, socket, head);

		expect(isAllowedOriginMock).toHaveBeenCalledWith('https://evil.example');
		expect((socket as unknown as MockSocket).destroyed).toBe(true);
		expect((socket as unknown as MockSocket).written.join('')).toContain('403 Forbidden');
	});

	it('rejects upgrade when Origin is literal "null" (sandboxed iframe) → 403', () => {
		isAllowedOriginMock.mockReturnValue(false);
		const socket = makeSocket();
		const request = makeRequest({ origin: 'null' });
		const head = Buffer.alloc(0);

		handleCollabUpgrade(request, socket, head);

		expect(isAllowedOriginMock).toHaveBeenCalledWith('null');
		expect((socket as unknown as MockSocket).destroyed).toBe(true);
	});

	it('skips writing to socket when already not writable, but still destroys', () => {
		isAllowedOriginMock.mockReturnValue(false);
		const socket = makeSocket({ writable: false });
		const request = makeRequest({ origin: 'https://evil.example' });
		const head = Buffer.alloc(0);

		handleCollabUpgrade(request, socket, head);

		expect((socket as unknown as MockSocket).written).toHaveLength(0);
		expect((socket as unknown as MockSocket).destroyed).toBe(true);
	});

	it('does NOT touch the socket beyond rejection (no upgrade headers leaked)', () => {
		isAllowedOriginMock.mockReturnValue(false);
		const socket = makeSocket();
		const request = makeRequest({ origin: 'https://evil.example' });
		const head = Buffer.alloc(0);

		handleCollabUpgrade(request, socket, head);

		const body = (socket as unknown as MockSocket).written.join('');
		expect(body).not.toContain('Sec-WebSocket-Accept');
		expect(body).not.toContain('Upgrade:');
	});

	// NOTE: the positive case (allowed origin → upgrade proceeds into
	// `wss.handleUpgrade`) is intentionally NOT covered here. Mocking the
	// `ws` library + Hocuspocus server lifecycle in unit-test scope adds
	// fragility for very little extra signal — the existing E2E
	// collaboration smoke tests exercise the happy path end-to-end and
	// would break loudly if Origin validation incorrectly rejected an
	// allowed Origin. This file owns the security-critical reject paths.
});
