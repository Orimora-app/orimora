import type { ClientInit } from '@sveltejs/kit/hooks';
import { installLogoutBufferCleanup } from '#lib/client/logout-buffers.ts';
import { logger } from '#lib/logger.ts';

/** Expired local editor buffers go when the app starts (design v3, §6.5). */
async function deleteExpiredLocalBuffers(): Promise<void> {
	try {
		// Loaded on demand: the buffer brings Yjs, which the entry bundle should not.
		const { deleteExpiredBuffers } =
			await import('#lib/components/editor/local-buffer/local-buffer.ts');
		await deleteExpiredBuffers();
	} catch (err) {
		logger.warn('Deleting expired local buffers failed', { error: err });
	}
}

export const init: ClientInit = () => {
	installLogoutBufferCleanup();
	// Not awaited: starting the app must not wait for IndexedDB.
	void deleteExpiredLocalBuffers();
};
