import {
	S3Client,
	PutObjectCommand,
	DeleteObjectCommand,
	HeadObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import type { StorageAdapter } from './types';

/**
 * T2: keys are always server-built from a teamId + random filename, but reject
 * anything that could escape its prefix as defence-in-depth (a future bug or a
 * manual DB write must not be able to address an arbitrary object).
 */
function isSafeKey(key: string): boolean {
	return key.length > 0 && !key.startsWith('/') && !key.includes('..') && !key.includes('\\');
}

/**
 * T4: S3-SDK errors can carry verbose request context (and the `logger` does
 * NOT redact). Reduce to a short, credential-free one-liner.
 */
function s3ErrorMessage(err: unknown): string {
	if (err && typeof err === 'object' && 'name' in err) {
		const name = String((err as { name: unknown }).name);
		const msg = 'message' in err ? String((err as { message: unknown }).message) : '';
		return `${name}: ${msg}`.slice(0, 200);
	}
	return String(err).slice(0, 200);
}

/**
 * S3-compatible object storage (AWS S3, MinIO, Cloudflare R2, Backblaze B2). The
 * bucket is PRIVATE: objects are served via short-lived presigned GET URLs that
 * the serving routes redirect to (T3/T5), never made publicly readable.
 *
 * `publicUrl` returns the same app-relative path as the local backend (the DB
 * stores that path; serving is the route's concern), so switching the driver
 * needs no URL migration — only a file backfill.
 */
export class S3Storage implements StorageAdapter {
	private readonly client: S3Client;
	private readonly bucket: string;
	private readonly urlPrefix: string;

	constructor(urlPrefix = '/uploads') {
		const s3 = config.storage.s3;
		this.bucket = s3.bucket;
		this.urlPrefix = urlPrefix;
		this.client = new S3Client({
			region: s3.region,
			endpoint: s3.endpoint || undefined,
			forcePathStyle: s3.forcePathStyle,
			credentials: { accessKeyId: s3.accessKey, secretAccessKey: s3.secretKey },
		});
	}

	async put(key: string, bytes: Buffer, opts: { contentType: string }): Promise<void> {
		if (!isSafeKey(key)) throw new Error(`storage(s3): unsafe key rejected on put: ${key}`);
		try {
			await this.client.send(
				new PutObjectCommand({
					Bucket: this.bucket,
					Key: key,
					Body: bytes,
					ContentType: opts.contentType,
				})
			);
		} catch (err) {
			logger.error('storage(s3): put failed', { key, error: s3ErrorMessage(err) });
			throw new Error(`storage(s3): put failed for ${key}`);
		}
	}

	async delete(key: string): Promise<void> {
		if (!isSafeKey(key)) {
			logger.warn('storage(s3): unsafe key, skipping delete', { key });
			return;
		}
		// S3 delete is idempotent (no error for a missing key). Best-effort: a
		// transient failure leaves an orphan object the reconcile job sweeps (T8),
		// rather than blocking the user-facing operation.
		try {
			await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
		} catch (err) {
			logger.warn('storage(s3): delete failed, orphan object left behind', {
				key,
				error: s3ErrorMessage(err),
			});
		}
	}

	async exists(key: string): Promise<boolean> {
		if (!isSafeKey(key)) return false;
		try {
			await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
			return true;
		} catch {
			return false;
		}
	}

	async list(prefix: string): Promise<string[]> {
		const keys: string[] = [];
		let token: string | undefined;
		do {
			const res = await this.client.send(
				new ListObjectsV2Command({
					Bucket: this.bucket,
					Prefix: prefix,
					ContinuationToken: token,
				})
			);
			for (const obj of res.Contents ?? []) {
				if (obj.Key) keys.push(obj.Key);
			}
			token = res.IsTruncated ? res.NextContinuationToken : undefined;
		} while (token);
		return keys;
	}

	async get(key: string): Promise<Buffer> {
		if (!isSafeKey(key)) throw new Error(`storage(s3): unsafe key rejected on get: ${key}`);
		const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
		if (!res.Body) throw new Error(`storage(s3): empty body for ${key}`);
		return Buffer.from(await res.Body.transformToByteArray());
	}

	async stat(key: string): Promise<{ lastModified: Date; size: number } | null> {
		if (!isSafeKey(key)) return null;
		try {
			const res = await this.client.send(
				new HeadObjectCommand({ Bucket: this.bucket, Key: key })
			);
			return { lastModified: res.LastModified ?? new Date(0), size: res.ContentLength ?? 0 };
		} catch {
			return null;
		}
	}

	publicUrl(key: string): string {
		return `${this.urlPrefix}/${key}`;
	}

	async presignedGetUrl(
		key: string,
		ttlSeconds: number,
		opts?: { contentType?: string; disposition?: 'inline' | 'attachment' }
	): Promise<string | null> {
		if (!isSafeKey(key)) throw new Error(`storage(s3): unsafe key rejected on presign: ${key}`);
		return getSignedUrl(
			this.client,
			new GetObjectCommand({
				Bucket: this.bucket,
				Key: key,
				// Pin the response headers so S3 can't be coaxed into serving a
				// surprising Content-Type, and SVG logos download instead of render.
				ResponseContentType: opts?.contentType,
				ResponseContentDisposition: opts?.disposition,
			}),
			{ expiresIn: ttlSeconds }
		);
	}
}
