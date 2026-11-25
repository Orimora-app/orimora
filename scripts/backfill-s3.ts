#!/usr/bin/env node
/* oxlint-disable no-console -- a command-line script: the console is its output */
/**
 * Migrate existing LOCAL uploads into the configured S3 bucket — run this BEFORE
 * flipping STORAGE_DRIVER to `s3` on a populated instance, or existing
 * attachments/avatars/logos become unreachable (every image 404s).
 *
 * Reuses the storage adapters: it reads `./uploads` via LocalFsStorage and
 * writes to the bucket via S3Storage, so the key layout and content types match
 * what the app would write itself.
 *
 * Prerequisite: S3_BUCKET / S3_ACCESS_KEY / S3_SECRET_KEY (+ optional
 * S3_ENDPOINT/S3_REGION) set in `.env`. STORAGE_DRIVER may stay `local` during
 * the migration — this script targets the bucket directly. Non-destructive
 * (local files are only read) and idempotent (re-run to catch new uploads).
 *
 * Usage:
 *   yarn storage:migrate-s3            # dry run — reports what would copy
 *   yarn storage:migrate-s3 --apply    # actually upload
 *
 * Run via tsx with the $env shim (see package.json): the bucket + credentials
 * come from `.env`.
 */
import { config } from '#lib/server/config.ts';
import { LocalFsStorage } from '#lib/server/services/storage/local-fs.ts';
import { S3Storage } from '#lib/server/services/storage/s3.ts';
import { backfillStorage } from '#lib/server/services/storage/backfill.ts';

const APPLY = process.argv.includes('--apply');

const s3 = config.storage.s3;
if (!s3.bucket || !s3.accessKey || !s3.secretKey) {
	console.error('Missing S3 config — set S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY in .env.');
	process.exit(1);
}

const source = new LocalFsStorage();
const dest = new S3Storage();

console.log(
	`Backfilling local uploads → s3://${s3.bucket}${APPLY ? '' : '   (DRY RUN — pass --apply to upload)'}`
);

const report = await backfillStorage(source, dest, {
	dryRun: !APPLY,
	onProgress: (done, total) => {
		if (done % 50 === 0 || done === total) process.stdout.write(`\r  ${done}/${total} …`);
	},
});

console.log(`\n`);
console.log(`Total:   ${report.total}`);
console.log(`Copied:  ${report.copied}${APPLY ? '' : ' (would copy)'}`);
console.log(`Skipped: ${report.skipped} (already in bucket)`);
console.log(`Failed:  ${report.failed}`);
console.log(`Bytes:   ${report.bytes}`);

if (report.failed > 0) {
	console.error('\nSome files failed — re-run to retry (idempotent).');
	process.exit(1);
}
if (!APPLY) {
	console.log(
		'\nDry run complete. Re-run with --apply, then set STORAGE_DRIVER=s3 and redeploy.'
	);
}
