import { and, eq } from 'drizzle-orm';
import type { Subscriber } from '#lib/server/event-bus.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { listGitMirrorConnectionIdsForCollection } from '#lib/server/services/folder-git-mirror.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * Auto-mirror on publish: when a document is published, enqueue a (debounced)
 * git-mirror sync for every enabled git_mirror folder connection of its
 * collection. Fire-and-forget — a failure here never blocks the publish.
 */
export const gitMirrorFolderSubscriber: Subscriber = (event) => {
	if (event.type !== 'document.published') return;
	const { db, teamId, modelId: documentId } = event;

	void (async () => {
		try {
			const [doc] = await db
				.select({ collectionId: documents.collectionId })
				.from(documents)
				.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
				.limit(1);
			if (!doc?.collectionId) return;

			const connectionIds = await listGitMirrorConnectionIdsForCollection(
				db,
				teamId,
				doc.collectionId
			);
			if (connectionIds.length === 0) return;

			const { queueFolderGitMirror } = await import('#lib/server/queues/index.ts');
			for (const connectionId of connectionIds) {
				await queueFolderGitMirror({
					connectionId,
					teamId,
					trigger: 'document.published',
					fullResync: false,
				});
			}
		} catch (err) {
			logger.error('git-mirror auto-sync dispatch failed', {
				documentId,
				teamId,
				error: err,
			});
		}
	})();
};
