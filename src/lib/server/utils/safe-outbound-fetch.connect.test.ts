import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';

import { safeOutboundFetch } from './safe-outbound-fetch';

/**
 * Regression for the production AI outage: the pinned-connect path must work
 * under Node's Happy-Eyeballs (`autoSelectFamily`, default-on Node 20+, always on
 * Node 24/26). That path connects via `lookupAndConnectMultiple`, which calls the
 * custom `lookup` with `{ all: true }` and expects an ARRAY of `{ address, family }`.
 * The previous single-address callback made Node read `addresses[0].address` as
 * `undefined` → "Invalid IP address: undefined", breaking every outbound request
 * (AI streaming, key validation, webhooks). This test exercises the REAL
 * `net.connect` against a local server — no resolver mock — so it actually hits
 * the lookup callback.
 */
describe('safeOutboundFetch — pinned connect under autoSelectFamily', () => {
	function startServer(): Promise<{ server: Server; port: number }> {
		return new Promise((resolve) => {
			const server = createServer((_req, res) => {
				res.writeHead(200, { 'content-type': 'text/plain' });
				res.end('pong');
			});
			server.listen(0, '127.0.0.1', () => {
				const addr = server.address();
				const port = typeof addr === 'object' && addr ? addr.port : 0;
				resolve({ server, port });
			});
		});
	}

	it('connects and reads the body through the pinned lookup', async () => {
		const { server, port } = await startServer();
		try {
			const { response, resolvedIps } = await safeOutboundFetch(`http://127.0.0.1:${port}/`, {
				requireHttps: false,
				allowPrivateIp: true,
			});
			expect(response.status).toBe(200);
			expect(await response.text()).toBe('pong');
			expect(resolvedIps).toContain('127.0.0.1');
		} finally {
			server.close();
		}
	});
});
