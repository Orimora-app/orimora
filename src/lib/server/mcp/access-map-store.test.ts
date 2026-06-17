import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	getCachedAccessMap,
	clearMcpAccessMap,
	clearAllMcpAccessMaps,
	mcpAccessMapCacheSize,
} from './access-map-store';
import type { AccessMap } from '../services/api-key-access';

function makeAccessMap(apiKeyId: string, restrictedMode = false): AccessMap {
	return {
		restrictedMode,
		apiKeyId,
		collections: new Map(),
		documents: new Map(),
	};
}

describe('access-map-store (F-08-007)', () => {
	beforeEach(() => {
		clearAllMcpAccessMaps();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('calls the loader exactly once for repeat reads inside the TTL', async () => {
		const loader = vi.fn(async () => makeAccessMap('key-1'));

		const a = await getCachedAccessMap('team-1', 'key-1', loader);
		const b = await getCachedAccessMap('team-1', 'key-1', loader);
		const c = await getCachedAccessMap('team-1', 'key-1', loader);

		expect(loader).toHaveBeenCalledTimes(1);
		expect(a).toBe(b);
		expect(b).toBe(c);
	});

	it('reloads after TTL elapses (60 s)', async () => {
		const loader = vi
			.fn<() => Promise<AccessMap>>()
			.mockResolvedValueOnce(makeAccessMap('key-1'))
			.mockResolvedValueOnce(makeAccessMap('key-1', true));

		await getCachedAccessMap('team-1', 'key-1', loader);
		vi.advanceTimersByTime(60_001);
		const second = await getCachedAccessMap('team-1', 'key-1', loader);

		expect(loader).toHaveBeenCalledTimes(2);
		expect(second.restrictedMode).toBe(true);
	});

	it('partitions cache by teamId + apiKeyId (no cross-team key collisions)', async () => {
		const loaderA = vi.fn(async () => makeAccessMap('key-shared'));
		const loaderB = vi.fn(async () => makeAccessMap('key-shared'));

		await getCachedAccessMap('team-A', 'key-shared', loaderA);
		await getCachedAccessMap('team-B', 'key-shared', loaderB);

		expect(loaderA).toHaveBeenCalledTimes(1);
		expect(loaderB).toHaveBeenCalledTimes(1);
		expect(mcpAccessMapCacheSize()).toBe(2);
	});

	it('clearMcpAccessMap drops a single entry without affecting others', async () => {
		const loaderA = vi.fn(async () => makeAccessMap('key-A'));
		const loaderB = vi.fn(async () => makeAccessMap('key-B'));

		await getCachedAccessMap('team-1', 'key-A', loaderA);
		await getCachedAccessMap('team-1', 'key-B', loaderB);
		clearMcpAccessMap('team-1', 'key-A');

		await getCachedAccessMap('team-1', 'key-A', loaderA);
		await getCachedAccessMap('team-1', 'key-B', loaderB);

		expect(loaderA).toHaveBeenCalledTimes(2);
		expect(loaderB).toHaveBeenCalledTimes(1);
	});

	it('propagates loader errors without caching them', async () => {
		const loader = vi
			.fn<() => Promise<AccessMap>>()
			.mockRejectedValueOnce(new Error('DB down'))
			.mockResolvedValueOnce(makeAccessMap('key-1'));

		await expect(getCachedAccessMap('team-1', 'key-1', loader)).rejects.toThrow('DB down');

		const recovered = await getCachedAccessMap('team-1', 'key-1', loader);
		expect(loader).toHaveBeenCalledTimes(2);
		expect(recovered.apiKeyId).toBe('key-1');
	});
});
