/**
 * Transport-neutral Git-Mirror core.
 *
 * The pure "given a repo config + a set of documents, clone → write Markdown +
 * assets → commit → push" operation, plus the security primitives around it
 * (SSRF/allow-list URL validation, PAT injection, credential scrubbing, orphaned
 * temp-dir sweep). Deliberately free of any publishing-channels / folder-connections
 * coupling — both callers depend on THIS, not on each other, so it survives the
 * curated-publishing teardown (design-git-mirror-connection.md §2).
 *
 * Credential handling: HTTPS PAT only, embedded in the remote URL
 * (`oauth2:<token>@host`). SSH deploy keys are intentionally NOT supported
 * (key material on disk is unacceptable in a shared server context).
 */
import { mkdtemp, rm, writeFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { simpleGit, type SimpleGit } from 'simple-git';
import { logger } from '#lib/server/logger.ts';
import { config } from '#lib/server/config.ts';
import { assertSafeOutboundUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { safeResolveInside } from '#lib/server/utils/path-containment.ts';

/** Absolute root directory for uploaded attachments (mirrors documents.export). */
const UPLOADS_DIR = join(process.cwd(), 'uploads', 'attachments');

/** URL path prefix for server-local attachment files. */
export const ATTACHMENT_PREFIX = '/uploads/attachments/';

const MAX_PUSH_RETRIES = 3;
const KNOWN_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'gitea.io', 'codeberg.org'];

/** Prefix shared by every git-mirror working dir (`mkdtemp`). */
const GIT_MIRROR_TMP_PREFIX = 'orimora-git-';

export class GitMirrorError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.name = 'GitMirrorError';
		this.code = code;
	}
}

/**
 * F-22-002: Scrubs embedded credentials from simple-git error messages before
 * they hit the structured logger. simple-git exposes the executed command
 * (incl. the clone URL with the embedded PAT) in `error.message`/`task.commands`/
 * `stderr`/`stdout`; this rewrites every `oauth2:<token>@` to `oauth2:***@`.
 */
export function scrubGitError(err: unknown): unknown {
	if (!(err instanceof Error)) return err;
	const scrubMsg = (s: string): string => s.replace(/oauth2:[^@\s/]+@/g, 'oauth2:***@');
	const out: Record<string, unknown> = {
		name: err.name,
		message: scrubMsg(err.message),
	};
	const taskCommands = (err as { task?: { commands?: unknown } }).task?.commands;
	if (Array.isArray(taskCommands)) {
		out.commands = taskCommands.map((c) => (typeof c === 'string' ? scrubMsg(c) : c));
	}
	const stderr = (err as { stderr?: unknown }).stderr;
	if (typeof stderr === 'string') out.stderr = scrubMsg(stderr);
	const stdout = (err as { stdout?: unknown }).stdout;
	if (typeof stdout === 'string') out.stdout = scrubMsg(stdout);
	return out;
}

/** Rewrites `oauth2:<token>@` → `oauth2:***@` in a plain string (DB errorMessage path). */
export function scrubCredentials(message: string): string {
	return message.replace(/oauth2:[^@\s/]+@/g, 'oauth2:***@');
}

interface ProseMirrorImageNode {
	type: string;
	content?: ProseMirrorImageNode[];
	attrs?: Record<string, unknown>;
}

/**
 * Recursively collects all `/uploads/attachments/...` src values from image
 * nodes in TipTap JSON, so referenced assets can be bundled alongside Markdown.
 */
export function collectLocalImageSrcs(node: unknown): string[] {
	const srcs = new Set<string>();
	function walk(n: ProseMirrorImageNode | null | undefined): void {
		if (!n || typeof n !== 'object') return;
		if (n.type === 'image') {
			const src = n.attrs?.src as string | undefined;
			if (src?.startsWith(ATTACHMENT_PREFIX)) srcs.add(src);
		}
		for (const child of n.content ?? []) walk(child);
	}
	walk(node as ProseMirrorImageNode);
	return Array.from(srcs);
}

/**
 * Validates that the Git repo URL targets an allowed host (A3-M-24).
 * Allow-list: known public hosts + configurable self-hosted via GIT_MIRROR_ALLOWED_HOSTS.
 * Additionally DNS-resolves + rejects private/reserved IPs (simple-git connects
 * directly, bypassing safeOutboundFetch — guards against DNS-rebind SSRF). Public
 * hosts are always rejected on a private IP; operator-listed self-hosted hosts may
 * legitimately live on a private network. Validated identically at save AND sync.
 */
export async function validateGitRepoUrl(rawUrl: string): Promise<void> {
	if (rawUrl.startsWith('git@') || rawUrl.startsWith('ssh://')) {
		throw new GitMirrorError(
			'INVALID_URL',
			'SSH URLs are not supported. Use an HTTPS URL with a Personal Access Token.'
		);
	}

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new GitMirrorError('INVALID_URL', `Invalid Git repo URL: ${rawUrl}`);
	}

	if (parsed.protocol !== 'https:') {
		throw new GitMirrorError('INVALID_URL', 'Only HTTPS Git repository URLs are supported.');
	}

	const host = parsed.hostname;
	const isKnownPublic = KNOWN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
	const isSelfHosted = config.gitMirrorAllowedHosts.some(
		(h) => host === h || host.endsWith(`.${h}`)
	);
	if (!isKnownPublic && !isSelfHosted) {
		throw new GitMirrorError(
			'DISALLOWED_HOST',
			`Git repo host "${host}" is not in the allow-list. Add it to GIT_MIRROR_ALLOWED_HOSTS.`
		);
	}

	try {
		await assertSafeOutboundUrl(rawUrl, {
			allowPrivateIp: isSelfHosted && !isKnownPublic,
		});
	} catch (err) {
		if (err instanceof SsrfError) {
			throw new GitMirrorError(
				'DISALLOWED_HOST',
				`Git repo host "${host}" resolves to a disallowed (private/reserved) address.`
			);
		}
		throw err;
	}
}

/**
 * Injects an HTTPS PAT into the remote URL
 * (`https://github.com/u/r` → `https://oauth2:<token>@github.com/u/r`).
 * Never logged — the returned URL must not appear in logs.
 */
function buildHttpsUrl(repoUrl: string, token: string): string {
	const u = new URL(repoUrl);
	u.username = 'oauth2';
	u.password = token;
	return u.toString();
}

/** URL-safe slug from a title, with a short-id fallback for empty/collision cases. */
export function slugifyDoc(title: string, id: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^\w\s-]/g, '')
		.trim()
		.replace(/[\s_-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return slug || id.slice(0, 8);
}

function renderCommitMessage(template: string, event: string, titles: string[]): string {
	const joined = titles.length === 1 ? titles[0] : `${titles.length} documents`;
	return template
		.replace('${event}', event)
		.replace('${doc.title}', joined ?? 'update')
		.replace('${count}', String(titles.length));
}

/** A document ready to mirror: slug + serialized Markdown + referenced local images. */
export interface MirrorDocument {
	id: string;
	title: string;
	slug: string;
	/** Markdown with image src rewritten to relative `./assets/{filename}` paths. */
	content: string;
	/** Local `/uploads/attachments/...` paths referenced by this document. */
	imageSrcs: string[];
	deletedAt: Date | null;
}

function buildMarkdownFile(doc: MirrorDocument, frontmatterMap: Record<string, string>): string {
	const fm: Record<string, unknown> = { title: doc.title };
	for (const [key, source] of Object.entries(frontmatterMap)) {
		// Only 'title' is a known source today; unknown sources are skipped (empty
		// frontmatter keys can fail an SSG's schema validation and break the build).
		if (source === 'title') fm[key] = doc.title;
	}
	const fmLines = Object.entries(fm)
		.filter(([, v]) => v !== null && v !== undefined)
		.map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
		.join('\n');
	return `---\n${fmLines}\n---\n\n${doc.content}`;
}

async function listMarkdownFiles(dir: string): Promise<string[]> {
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		return entries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name);
	} catch {
		return [];
	}
}

async function listAssetFiles(dir: string): Promise<string[]> {
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		return entries.filter((e) => e.isFile()).map((e) => e.name);
	} catch {
		return [];
	}
}

async function cleanup(tempDir: string): Promise<void> {
	await rm(tempDir, { recursive: true, force: true }).catch((err) =>
		logger.error('Git-mirror: failed to clean temp dir', { tempDir, error: err })
	);
}

/** Config a sync needs — repo coordinates + the PAT + optional frontmatter map. */
export interface GitMirrorSyncConfig {
	repoUrl: string;
	branch: string;
	pathPrefix: string;
	commitMessageTemplate: string;
	httpsToken: string;
	frontmatterMap?: Record<string, string>;
}

export interface GitMirrorSyncResult {
	committed: boolean;
	commitSha: string | null;
	durationMs: number;
	/** Per-document committed file path (relative to pathPrefix) for caller bookkeeping. */
	written: Array<{ id: string; file: string }>;
}

/**
 * The pure git operation: clone → write the given docs (+ their assets) → prune
 * stale files (fullResync) → commit → push (retry on conflict) → cleanup. No DB,
 * no channel/connection knowledge. Throws (credential-scrubbed) on failure; the
 * temp dir is always removed. `label` only tags logs (e.g. the connection id).
 */
export async function syncToGitMirror(
	cfg: GitMirrorSyncConfig,
	docs: MirrorDocument[],
	opts: { fullResync: boolean; event: string; label: string }
): Promise<GitMirrorSyncResult> {
	await validateGitRepoUrl(cfg.repoUrl);

	const tempDir = await mkdtemp(
		join(tmpdir(), `${GIT_MIRROR_TMP_PREFIX}${opts.label.slice(0, 8)}-`)
	);
	const start = performance.now();

	try {
		const cloneUrl = buildHttpsUrl(cfg.repoUrl, cfg.httpsToken);
		const git: SimpleGit = simpleGit();
		logger.info('Git-mirror: cloning repo', { label: opts.label, branch: cfg.branch });
		await git.clone(cloneUrl, tempDir, ['--branch', cfg.branch, '--depth', '1']);

		const repoGit = simpleGit(tempDir);
		await repoGit.addConfig('user.name', 'Orimora Publishing');
		await repoGit.addConfig('user.email', 'publishing@orimora.app');

		// Defense-in-depth: re-check pathPrefix containment at use time even though
		// it is validated on save (DB could be edited / a migration could loosen rules).
		const activePrefix = cfg.pathPrefix ? safeResolveInside(tempDir, cfg.pathPrefix) : tempDir;
		if (!activePrefix) {
			throw new GitMirrorError(
				'PATH_TRAVERSAL',
				`pathPrefix "${cfg.pathPrefix}" escapes the working directory`
			);
		}
		await mkdir(activePrefix, { recursive: true });

		const expectedFiles = new Set<string>();
		const expectedAssets = new Set<string>();
		const changedTitles: string[] = [];
		const written: Array<{ id: string; file: string }> = [];

		const assetsDir = join(activePrefix, 'assets');
		await mkdir(assetsDir, { recursive: true });

		for (const doc of docs) {
			if (doc.deletedAt) continue;
			// `doc.slug` is DB-controlled — containment-check the join so a corrupted
			// `../` slug can't overwrite arbitrary files in (or above) the repo.
			const filePath = safeResolveInside(activePrefix, `${doc.slug}.md`);
			if (!filePath) {
				logger.warn('Git-mirror: doc slug escapes activePrefix, skipping', {
					label: opts.label,
					slug: doc.slug,
				});
				continue;
			}
			await writeFile(filePath, buildMarkdownFile(doc, cfg.frontmatterMap ?? {}), 'utf-8');
			expectedFiles.add(`${doc.slug}.md`);
			changedTitles.push(doc.title);
			written.push({ id: doc.id, file: `${doc.slug}.md` });

			// Copy referenced images into assets/. image src is user-controlled (TipTap
			// content) → containment-guard both source (uploads dir) and dest (assets).
			for (const src of doc.imageSrcs) {
				const filename = basename(src);
				expectedAssets.add(filename);
				const diskPath = safeResolveInside(
					UPLOADS_DIR,
					src.slice(ATTACHMENT_PREFIX.length)
				);
				if (!diskPath) {
					logger.warn('Git-mirror: image src escapes uploads dir, skipping', {
						label: opts.label,
						src,
					});
					continue;
				}
				const destPath = safeResolveInside(assetsDir, filename);
				if (!destPath) {
					logger.warn('Git-mirror: asset filename escapes assets dir, skipping', {
						label: opts.label,
						src,
						filename,
					});
					continue;
				}
				try {
					await writeFile(destPath, await readFile(diskPath));
				} catch (err) {
					logger.warn('Git-mirror: attachment file not found, skipping', {
						label: opts.label,
						src,
						error: err,
					});
				}
			}
		}

		// Full-resync: prune stale .md + asset files no longer expected.
		if (opts.fullResync) {
			for (const filename of await listMarkdownFiles(activePrefix)) {
				if (!expectedFiles.has(filename)) {
					await repoGit.rm([join(activePrefix.replace(tempDir + '/', ''), filename)]);
				}
			}
			for (const filename of await listAssetFiles(assetsDir)) {
				if (!expectedAssets.has(filename)) {
					await repoGit.rm([join(assetsDir.replace(tempDir + '/', ''), filename)]);
				}
			}
		}

		await repoGit.add('.');
		if ((await repoGit.status()).isClean()) {
			logger.info('Git-mirror: no changes to commit', { label: opts.label });
			return {
				committed: false,
				commitSha: null,
				durationMs: Math.round(performance.now() - start),
				written,
			};
		}

		await repoGit.commit(
			renderCommitMessage(cfg.commitMessageTemplate, opts.event, changedTitles)
		);

		let pushed = false;
		for (let attempt = 1; attempt <= MAX_PUSH_RETRIES; attempt++) {
			try {
				await repoGit.push('origin', cfg.branch);
				pushed = true;
				break;
			} catch (err) {
				if (attempt < MAX_PUSH_RETRIES) {
					logger.warn('Git-mirror push conflict — pulling and retrying', {
						label: opts.label,
						attempt,
						error: scrubGitError(err),
					});
					await repoGit.pull('origin', cfg.branch, ['--rebase']);
				} else {
					throw err;
				}
			}
		}
		if (!pushed) throw new GitMirrorError('PUSH_FAILED', 'Push failed after all retries');

		const commitSha = (await repoGit.log(['-1'])).latest?.hash ?? 'unknown';
		const durationMs = Math.round(performance.now() - start);
		logger.info('Git-mirror: push successful', {
			label: opts.label,
			commitSha,
			files: changedTitles.length,
			durationMs,
		});
		return { committed: true, commitSha, durationMs, written };
	} finally {
		await cleanup(tempDir);
	}
}

/**
 * F-22-011: removes orphaned `orimora-git-*` temp dirs left behind when a publish
 * process is hard-killed before its cleanup runs. Each holds a cloned repo whose
 * `.git/config` embeds the customer PAT. Only dirs older than `maxAgeMs` are
 * removed (never a concurrent in-flight sync). Returns the number removed.
 */
export async function sweepOrphanedGitMirrorDirs(maxAgeMs = 60 * 60 * 1000): Promise<number> {
	const base = tmpdir();
	let names: string[];
	try {
		names = await readdir(base);
	} catch {
		return 0;
	}

	const now = Date.now();
	let removed = 0;
	for (const name of names) {
		if (!name.startsWith(GIT_MIRROR_TMP_PREFIX)) continue;
		const full = join(base, name);
		try {
			const st = await stat(full);
			if (!st.isDirectory() || now - st.mtimeMs < maxAgeMs) continue;
			await rm(full, { recursive: true, force: true });
			removed++;
		} catch (err) {
			logger.warn('Git-mirror: failed to sweep temp dir', { dir: name, error: err });
		}
	}

	if (removed > 0) logger.info('Git-mirror: swept orphaned temp dirs', { removed });
	return removed;
}
