import { LocalFsStorage } from './local-fs';
import { S3Storage } from './s3';
import { isS3Storage } from '$lib/server/config';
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

export type { StorageAdapter } from './types';
