import { LocalFsStorage } from './local-fs';
import { S3Storage } from './s3';
import { isS3Storage } from '#lib/server/config.ts';
import type { StorageAdapter } from './types';

let _storage: StorageAdapter | null = null;

/**
 * Returns the configured storage backend (memoised), selected by
 * `config.storage.driver` (`STORAGE_DRIVER`): the S3-compatible backend when
 * `s3`, otherwise the local filesystem. See `internal/backlog/design-s3-object-storage.md`.
 */
export function getStorage(): StorageAdapter {
	if (!_storage) {
		_storage = isS3Storage() ? new S3Storage() : new LocalFsStorage();
	}
	return _storage;
}

/**
 * Maps a public URL path to its storage key. Handles both attachment URLs
 * (`/uploads/attachments/x` → `attachments/x`) and team-scoped asset URLs that
 * sit at the root (`/logos/x` → `logos/x`, `/avatars/x` → `avatars/x`).
 */
export function storageKeyFromUrl(url: string): string {
	return url.replace(/^\/uploads\//, '').replace(/^\//, '');
}

export type { StorageAdapter } from './types';
