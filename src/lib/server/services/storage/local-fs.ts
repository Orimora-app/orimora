import {
	unlink,
	writeFile,
	mkdir,
	access,
	readdir,
	readFile,
	stat as fsStat,
} from 'node:fs/promises';
import { join, dirname, relative, sep } from 'node:path';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';
import { logger } from '#lib/server/logger.ts';
import type { StorageAdapter } from './types';

/** Root for served uploads — files land under `<cwd>/uploads/<key>`. */
const UPLOADS_ROOT = join(process.cwd(), 'uploads');
/** URL prefix under which the static handler / upload routes serve the files. */
const URL_PREFIX = '/uploads';

/** Recursively collect file keys (relative to `root`, forward-slash separated). */
async function walkFiles(dir: string, root: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	const out: string[] = [];
	for (const e of entries) {
		const abs = join(dir, e.name);
		if (e.isDirectory()) out.push(...(await walkFiles(abs, root)));
		else if (e.isFile()) out.push(relative(root, abs).split(sep).join('/'));
	}
	return out;
}

/**
 * Local-filesystem storage backend (the default). Writes under `<cwd>/uploads`
 * and serves at `/uploads/<key>`, preserving the historical on-disk layout
 * exactly. Every path is containment-checked against the uploads root before a
 * write or delete, so a traversal payload (from a future bug or a manual DB
 * write) can never touch a file outside it.
 */
export class LocalFsStorage implements StorageAdapter {
	/**
	 * @param root      filesystem root for keys (default `<cwd>/uploads`)
	 * @param urlPrefix public URL prefix (default `/uploads`)
	 * Both are injectable for tests; production uses the defaults.
	 */
	constructor(
		private readonly root: string = UPLOADS_ROOT,
		private readonly urlPrefix: string = URL_PREFIX
	) {}

	async put(key: string, bytes: Buffer, _opts: { contentType: string }): Promise<void> {
		// `_opts.contentType` is intentionally unused here — it is S3 object
		// metadata; the local FS derives the type from the extension at serve time.
		const dest = safeResolveInside(this.root, key);
		if (!dest) throw new Error(`storage: key escapes uploads root: ${key}`);
		await mkdir(dirname(dest), { recursive: true });
		await writeFile(dest, bytes);
	}

	async delete(key: string): Promise<void> {
		const dest = safeResolveInside(this.root, key);
		if (!dest) {
			logger.warn('storage: key escapes uploads root, skipping delete', { key });
			return;
		}
		await unlink(dest).catch((err: unknown) => {
			// ENOENT is fine — delete is idempotent. Log anything else.
			if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				logger.warn('storage: could not delete object', { key, error: err });
			}
		});
	}

	async exists(key: string): Promise<boolean> {
		const dest = safeResolveInside(this.root, key);
		if (!dest) return false;
		return access(dest).then(
			() => true,
			() => false
		);
	}

	async list(prefix: string): Promise<string[]> {
		const base = safeResolveInside(this.root, prefix);
		if (!base) return [];
		return walkFiles(base, this.root);
	}

	async get(key: string): Promise<Buffer> {
		const dest = safeResolveInside(this.root, key);
		if (!dest) throw new Error(`storage: key escapes uploads root: ${key}`);
		return readFile(dest);
	}

	async stat(key: string): Promise<{ lastModified: Date; size: number } | null> {
		const dest = safeResolveInside(this.root, key);
		if (!dest) return null;
		try {
			const s = await fsStat(dest);
			return { lastModified: s.mtime, size: s.size };
		} catch {
			return null;
		}
	}

	publicUrl(key: string): string {
		return `${this.urlPrefix}/${key}`;
	}

	async presignedGetUrl(): Promise<string | null> {
		// No signing for local files — the serving route streams them directly.
		return null;
	}
}
