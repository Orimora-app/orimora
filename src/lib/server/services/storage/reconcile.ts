import { isNotNull } from 'drizzle-orm';
import type { DbOrTx as Db } from '$lib/server/db';
import { attachments, users, teams } from '$lib/server/db/schema';
import { logger } from '$lib/server/logger';
import { getTeamPreferences } from '../teams';
import { getStorage } from './index';

/** url_path → storage key: `/uploads/attachments/X` → `attachments/X`; `/avatars/X` → `avatars/X`. */
function keyFromUrl(url: string): string {
	return url.replace(/^\/uploads\//, '').replace(/^\//, '');
}

/**
 * Every storage key currently referenced by a DB row. Drawn from the
 * authoritative URL columns (not `storage_objects`, which doesn't track
 * team-less avatars), so a legitimate file is never seen as an orphan.
 */
async function getReferencedKeys(db: Db): Promise<Set<string>> {
	const keys = new Set<string>();
	const [atts, avs, tms] = await Promise.all([
		db.select({ url: attachments.url }).from(attachments),
		db.select({ url: users.avatarUrl }).from(users).where(isNotNull(users.avatarUrl)),
		db.select({ prefs: teams.preferences }).from(teams),
	]);
	for (const a of atts) if (a.url) keys.add(keyFromUrl(a.url));
	for (const u of avs) if (u.url) keys.add(keyFromUrl(u.url));
	for (const t of tms) {
		const logoUrl = getTeamPreferences(t.prefs).logoUrl;
		if (logoUrl) keys.add(keyFromUrl(logoUrl));
	}
	return keys;
}

export interface ReconcileReport {
	scanned: number;
	orphaned: number;
	deleted: number;
	skippedRecent: number;
}

/**
 * Threat-model T8: deletes storage objects that no DB row references AND that
 * are older than `minAgeMs` (default 24h). The age guard is essential — it
 * avoids racing a just-uploaded file whose DB row hasn't committed yet (which
 * would briefly look orphaned). Primarily catches S3 objects left behind by a
 * best-effort delete that transiently failed; backend-agnostic (also sweeps the
 * local FS). `dryRun` reports without deleting. Returns counts.
 */
export async function reconcileOrphanedStorage(
	db: Db,
	opts?: { dryRun?: boolean; minAgeMs?: number; now?: number }
): Promise<ReconcileReport> {
	const minAgeMs = opts?.minAgeMs ?? 24 * 60 * 60 * 1000;
	const now = opts?.now ?? Date.now();
	const storage = getStorage();

	const [referenced, keys] = await Promise.all([getReferencedKeys(db), storage.list('')]);
	const report: ReconcileReport = {
		scanned: keys.length,
		orphaned: 0,
		deleted: 0,
		skippedRecent: 0,
	};

	for (const key of keys) {
		if (referenced.has(key)) continue;
		report.orphaned++;
		const meta = await storage.stat(key);
		// Only delete objects confidently older than the grace window — a missing
		// stat or a too-recent file is left alone.
		if (!meta || now - meta.lastModified.getTime() < minAgeMs) {
			report.skippedRecent++;
			continue;
		}
		if (!opts?.dryRun) await storage.delete(key);
		report.deleted++;
	}

	if (report.orphaned > 0) {
		logger.info('Storage reconcile complete', { ...report, dryRun: opts?.dryRun ?? false });
	}
	return report;
}
