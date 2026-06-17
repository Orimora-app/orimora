#!/usr/bin/env node
/**
 * F-03-021 backfill: populate `storage_objects` from the three legacy
 * sources (attachments, user avatars, team logos) so quota aggregation
 * sees pre-existing files immediately after deploying migration 0059.
 *
 * Idempotent: the (url_path) UNIQUE constraint means re-runs skip rows
 * that already exist. Files missing on disk are skipped with a warning;
 * the legacy URL column stays untouched (so a future restore from
 * backup auto-heals the storage_objects row on the next backfill run).
 *
 * Usage:
 *   yarn storage:backfill           # report-only (dry-run)
 *   yarn storage:backfill -- --apply
 *
 * Run once after applying migration 0059. Cheap (no recomputation, no
 * file reads after the initial fs.stat) — safe to re-run any time.
 */
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import postgres from 'postgres';
import { loadEnv } from './lib/load-env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
loadEnv(resolve(root, '.env'));

const databaseUrl =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

const APPLY = process.argv.includes('--apply');
const UPLOADS_ROOT = resolve(root, 'uploads');

/** Resolve a `/uploads/...` URL to its absolute on-disk path. */
function urlToDisk(urlPath) {
	// Avatars and logos are served from `/avatars/...` and `/logos/...`
	// respectively; attachments live under `/uploads/attachments/...`.
	if (urlPath.startsWith('/uploads/')) {
		return resolve(root, urlPath.slice(1)); // strip leading '/'
	}
	if (urlPath.startsWith('/avatars/')) {
		return join(UPLOADS_ROOT, 'avatars', urlPath.replace(/^\/avatars\//, ''));
	}
	if (urlPath.startsWith('/logos/')) {
		return join(UPLOADS_ROOT, 'logos', urlPath.replace(/^\/logos\//, ''));
	}
	return null;
}

async function main() {
	console.log(`storage-backfill: ${APPLY ? 'APPLY mode' : 'dry-run (use --apply to write)'}`);
	console.log(`storage-backfill: DB = ${databaseUrl.replace(/:[^:@]+@/, ':****@')}`);

	const sql = postgres(databaseUrl, { max: 1 });

	try {
		const inserted = { attachment: 0, avatar: 0, team_logo: 0 };
		const skipped = { missingOnDisk: 0, alreadyTracked: 0 };

		// 1) Attachments — size lives in attachments.size, so no fs.stat
		//    needed. Skip rows already linked via url_path UNIQUE.
		const attachments = await sql`
			SELECT a.id, a.team_id, a.created_by_id, a.url, a.size
			FROM attachments a
			LEFT JOIN storage_objects so ON so.url_path = a.url
			WHERE so.id IS NULL
		`;
		console.log(`storage-backfill: attachments to backfill: ${attachments.length}`);
		for (const a of attachments) {
			if (APPLY) {
				await sql`
					INSERT INTO storage_objects (team_id, owner_user_id, kind, url_path, size_bytes)
					VALUES (${a.team_id}, ${a.created_by_id}, 'attachment', ${a.url}, ${a.size})
					ON CONFLICT (url_path) DO NOTHING
				`;
			}
			inserted.attachment++;
		}

		// 2) Avatars — fs.stat() required because legacy users.avatar_url
		//    has no size column. teamId is REQUIRED for storage_objects
		//    so users without a team are skipped (they couldn't quota-bill
		//    anyone anyway).
		const avatars = await sql`
			SELECT u.id AS user_id, u.team_id, u.avatar_url
			FROM users u
			LEFT JOIN storage_objects so ON so.url_path = u.avatar_url
			WHERE u.avatar_url IS NOT NULL
			  AND u.team_id IS NOT NULL
			  AND so.id IS NULL
		`;
		console.log(`storage-backfill: avatars to backfill: ${avatars.length}`);
		for (const u of avatars) {
			const disk = urlToDisk(u.avatar_url);
			if (!disk) {
				skipped.missingOnDisk++;
				continue;
			}
			let sizeBytes;
			try {
				const s = await stat(disk);
				sizeBytes = s.size;
			} catch (err) {
				console.warn(
					`  skip avatar (missing on disk): ${u.avatar_url} (${err.code ?? err.message})`
				);
				skipped.missingOnDisk++;
				continue;
			}
			if (APPLY) {
				const [row] = await sql`
					INSERT INTO storage_objects (team_id, owner_user_id, kind, url_path, size_bytes)
					VALUES (${u.team_id}, ${u.user_id}, 'avatar', ${u.avatar_url}, ${sizeBytes})
					ON CONFLICT (url_path) DO NOTHING
					RETURNING id
				`;
				if (row?.id) {
					await sql`
						UPDATE users SET avatar_storage_object_id = ${row.id} WHERE id = ${u.user_id}
					`;
				}
			}
			inserted.avatar++;
		}

		// 3) Team logos — logo URL is stored in teams.preferences->>'logoUrl'
		//    (JSON), not its own column. We still need fs.stat for size.
		const logos = await sql`
			SELECT t.id AS team_id, (t.preferences->>'logoUrl') AS logo_url
			FROM teams t
			LEFT JOIN storage_objects so ON so.url_path = t.preferences->>'logoUrl'
			WHERE t.preferences ? 'logoUrl'
			  AND (t.preferences->>'logoUrl') IS NOT NULL
			  AND so.id IS NULL
		`;
		console.log(`storage-backfill: team logos to backfill: ${logos.length}`);
		for (const t of logos) {
			const disk = urlToDisk(t.logo_url);
			if (!disk) {
				skipped.missingOnDisk++;
				continue;
			}
			let sizeBytes;
			try {
				const s = await stat(disk);
				sizeBytes = s.size;
			} catch (err) {
				console.warn(
					`  skip logo (missing on disk): ${t.logo_url} (${err.code ?? err.message})`
				);
				skipped.missingOnDisk++;
				continue;
			}
			if (APPLY) {
				const [row] = await sql`
					INSERT INTO storage_objects (team_id, owner_user_id, kind, url_path, size_bytes)
					VALUES (${t.team_id}, NULL, 'team_logo', ${t.logo_url}, ${sizeBytes})
					ON CONFLICT (url_path) DO NOTHING
					RETURNING id
				`;
				if (row?.id) {
					await sql`
						UPDATE teams SET logo_storage_object_id = ${row.id} WHERE id = ${t.team_id}
					`;
				}
			}
			inserted.team_logo++;
		}

		console.log('\nstorage-backfill: summary');
		console.log(`  attachments: ${inserted.attachment}`);
		console.log(`  avatars:     ${inserted.avatar}`);
		console.log(`  team logos:  ${inserted.team_logo}`);
		console.log(`  skipped (missing on disk): ${skipped.missingOnDisk}`);
		console.log(
			APPLY
				? '\nstorage-backfill: APPLIED — re-run with --apply is a no-op (idempotent).'
				: '\nstorage-backfill: dry-run only. Re-run with --apply to write.'
		);
	} finally {
		await sql.end();
	}
}

main().catch((err) => {
	console.error('storage-backfill: failed', err);
	process.exit(1);
});
