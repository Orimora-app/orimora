import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db';
import { subscriptions } from '../db/schema';

export const subscribeSchema = z
	.object({
		documentId: z.string().uuid().optional(),
		collectionId: z.string().uuid().optional(),
		event: z.enum(['all', 'comments', 'updates']).optional(),
	})
	.refine((d) => d.documentId ?? d.collectionId, {
		message: 'Either documentId or collectionId must be provided',
	});

export async function subscribe(
	db: DbOrTx,
	userId: string,
	teamId: string,
	opts: { documentId?: string; collectionId?: string; event?: string }
) {
	const event = opts.event ?? 'all';

	await db
		.insert(subscriptions)
		.values({
			userId,
			teamId,
			documentId: opts.documentId ?? null,
			collectionId: opts.collectionId ?? null,
			event,
		})
		.onConflictDoNothing();
}

export async function unsubscribe(
	db: DbOrTx,
	userId: string,
	opts: { documentId?: string; collectionId?: string; event?: string }
) {
	const event = opts.event ?? 'all';

	if (opts.documentId) {
		await db
			.delete(subscriptions)
			.where(
				and(
					eq(subscriptions.userId, userId),
					eq(subscriptions.documentId, opts.documentId),
					eq(subscriptions.event, event)
				)
			);
	} else if (opts.collectionId) {
		await db
			.delete(subscriptions)
			.where(
				and(
					eq(subscriptions.userId, userId),
					eq(subscriptions.collectionId, opts.collectionId),
					eq(subscriptions.event, event)
				)
			);
	}
}

export async function isSubscribed(
	db: DbOrTx,
	userId: string,
	opts: { documentId?: string; collectionId?: string }
): Promise<boolean> {
	if (opts.documentId) {
		const rows = await db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(
				and(eq(subscriptions.userId, userId), eq(subscriptions.documentId, opts.documentId))
			)
			.limit(1);
		return rows.length > 0;
	}
	if (opts.collectionId) {
		const rows = await db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(
				and(
					eq(subscriptions.userId, userId),
					eq(subscriptions.collectionId, opts.collectionId)
				)
			)
			.limit(1);
		return rows.length > 0;
	}
	return false;
}

/**
 * Returns all user IDs subscribed to a document (for notification dispatch).
 */
export async function getDocumentSubscribers(db: DbOrTx, documentId: string): Promise<string[]> {
	const rows = await db
		.select({ userId: subscriptions.userId })
		.from(subscriptions)
		.where(eq(subscriptions.documentId, documentId));
	return rows.map((r) => r.userId);
}
