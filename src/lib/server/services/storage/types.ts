/**
 * Backend-agnostic object storage for user uploads (attachments today; avatars
 * and team logos follow in phase 2). Phase 1 ships only the local-filesystem
 * implementation; the S3-compatible backend is added in phase 3. See
 * `internal/backlog/design-s3-object-storage.md`.
 *
 * `key` is the storage path WITHOUT a leading slash, e.g.
 * `attachments/{teamId}/{file}`. It is always built server-side from a teamId
 * and a random filename — never from client input — so it cannot carry a
 * traversal payload. Implementations still containment-check defensively (T2 in
 * the threat model).
 */
export interface StorageAdapter {
	/** Write `bytes` at `key`, creating any parent path as needed. `contentType` is metadata for backends that store it (S3); the local backend ignores it. */
	put(key: string, bytes: Buffer, opts: { contentType: string }): Promise<void>;
	/** Remove the object at `key`. Idempotent — a missing object is not an error. */
	delete(key: string): Promise<void>;
	/** True iff an object exists at `key`. */
	exists(key: string): Promise<boolean>;
	/**
	 * Every key under `prefix` (no leading slash), e.g. `attachments/`. Used by
	 * the uploads-backup `replicate` mode and the migration backfill — both walk
	 * the whole store, so this returns the full list (paginated internally).
	 */
	list(prefix: string): Promise<string[]>;
	/** Reads the object at `key` into a Buffer. Throws if it does not exist. */
	get(key: string): Promise<Buffer>;
	/**
	 * Last-modified time + size of the object at `key`, or `null` if missing.
	 * Used by the reconcile job to skip objects too recent to be orphans (a
	 * just-uploaded file whose DB row hasn't committed yet must not be deleted).
	 */
	stat(key: string): Promise<{ lastModified: Date; size: number } | null>;
	/** Public (servable) URL path for `key`, e.g. `/uploads/attachments/…`. */
	publicUrl(key: string): string;
	/**
	 * A short-lived signed URL to GET the object straight from the backend, or
	 * `null` when the backend does not sign (local FS — the serving route streams
	 * the file itself). The serving routes redirect to this when it is non-null,
	 * keeping the bucket private while offloading the bytes (T3/T5).
	 *
	 * `opts.contentType`/`opts.disposition` pin the `Content-Type` and
	 * `Content-Disposition` the backend returns. Logos pass
	 * `disposition: 'attachment'` for SVGs so a top-level navigation downloads
	 * rather than renders them — the app's per-response SVG CSP (L-9) cannot
	 * apply once S3 serves the bytes directly.
	 */
	presignedGetUrl(
		key: string,
		ttlSeconds: number,
		opts?: { contentType?: string; disposition?: 'inline' | 'attachment' }
	): Promise<string | null>;
}
