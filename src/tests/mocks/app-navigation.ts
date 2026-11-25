import { vi } from 'vitest';

export const goto = vi.fn().mockResolvedValue(undefined);
export const invalidate = vi.fn().mockResolvedValue(undefined);
export const invalidateAll = vi.fn().mockResolvedValue(undefined);
export const refreshAll = vi.fn().mockResolvedValue(undefined);
export const preloadData = vi.fn().mockResolvedValue(undefined);
export const pushState = vi.fn();
export const replaceState = vi.fn();
