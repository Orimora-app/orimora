import { eq } from 'drizzle-orm';
import { appSettings } from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

/**
 * Read a global (instance-wide) setting. Returns `null` when unset.
 * Values are plain JSON — see `app_settings` schema.
 */
export async function getAppSetting<T = unknown>(db: DbOrTx, key: string): Promise<T | null> {
	const [row] = await db
		.select({ value: appSettings.value })
		.from(appSettings)
		.where(eq(appSettings.key, key))
		.limit(1);
	return (row?.value as T | undefined) ?? null;
}

/** Upsert a global setting. */
export async function setAppSetting(db: DbOrTx, key: string, value: unknown): Promise<void> {
	const now = new Date();
	await db
		.insert(appSettings)
		.values({ key, value, updatedAt: now })
		.onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } });
}
