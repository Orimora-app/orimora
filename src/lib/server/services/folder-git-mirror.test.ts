/**
 * Git-mirror folder connections. Compliance-critical: stores a Git PAT and gates on
 * two-level auth. The git mechanics live in (separately tested) git-mirror-core and
 * are MOCKED here — this suite covers the security/DB layer: encrypted-at-rest config
 * (no plaintext PAT, no secret in API output), ACL denial, delivery recording, and
 * rolling-window auto-pause.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('./git-mirror-core', async (orig) => {
	const actual = await orig<typeof import('./git-mirror-core')>();
	return {
		...actual,
		validateGitRepoUrl: vi.fn().mockResolvedValue(undefined),
		syncToGitMirror: vi.fn().mockResolvedValue({
			committed: true,
			commitSha: 'abc123',
			durationMs: 5,
			written: [],
		}),
	};
});

import {
	createGitMirrorConnection,
	listGitMirrorConnections,
	executeFolderGitMirrorSync,
	checkAndPauseGitMirrorConnection,
} from './folder-git-mirror';
import { syncToGitMirror } from './git-mirror-core';
import { AccessDeniedError } from './access-control';
import { createCollection } from './collections';
import { config } from '#lib/server/config.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../tests/helpers/db';
import { folderConnections, gitMirrorDeliveries } from '#lib/server/db/schema/index.ts';
import type { ServiceActor } from './access-control';

describe('Git-mirror folder connections (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	// The sync loads the Markdown serializer (the whole TipTap stack) lazily on its
	// first call. Cold, that takes ~2.5 s and over 5 s on a busy machine, which put
	// the first sync test past the per-test timeout. Load it here instead, under a
	// hook budget sized for a cold import.
	beforeAll(async () => {
		await import('#lib/utils/markdown.ts');
	}, 30_000);

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('gitmirror-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Docs', teamId, createdById: userId });
		collectionId = col.id;
	});

	function manager(): ServiceActor {
		return makeTestActor({ userId, teamId, capabilities: ['collection.share'] });
	}

	async function create(repoUrl = 'https://github.com/acme/site') {
		return createGitMirrorConnection(getDb(), manager(), {
			collectionId,
			repoUrl,
			token: 'test-pat-supersecret-value-1234567890',
		});
	}

	it('stores the config encrypted (no plaintext PAT) and never returns the token', async () => {
		const db = getDb();
		const conn = await create();
		expect(conn).not.toHaveProperty('token');
		expect(conn).not.toHaveProperty('httpsToken');
		expect(conn.repoUrl).toBe('https://github.com/acme/site');
		expect(conn.branch).toBe('main');

		const [row] = await db
			.select({
				enc: folderConnections.configEncrypted,
				apiKeyId: folderConnections.apiKeyId,
			})
			.from(folderConnections)
			.where(eq(folderConnections.id, conn.id));
		expect(row!.apiKeyId).toBeNull();
		expect(row!.enc).toBeTruthy();
		expect(row!.enc).not.toContain('test-pat-supersecret');
		// Decrypts back to the PAT (round-trip) with the git-mirror key.
		const cfg = JSON.parse(decrypt(row!.enc!, config.gitMirrorEncryptionKey));
		expect(cfg.httpsToken).toBe('test-pat-supersecret-value-1234567890');
	});

	it('list exposes repoUrl but never the token', async () => {
		const db = getDb();
		await create('https://github.com/acme/blog');
		const list = await listGitMirrorConnections(db, manager(), collectionId);
		expect(list.length).toBeGreaterThanOrEqual(1);
		for (const c of list) {
			expect(c).not.toHaveProperty('httpsToken');
			expect(c.repoUrl).toMatch(/^https:\/\/github\.com\//);
		}
	});

	it('rejects creation without collection.share (NO_CAPABILITY)', async () => {
		const db = getDb();
		const noCap = makeTestActor({ userId, teamId, capabilities: [] });
		await expect(
			createGitMirrorConnection(db, noCap, {
				collectionId,
				repoUrl: 'https://github.com/acme/x',
				token: 'test-pat-x-1234567890123456',
			})
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('records a success delivery + last_synced_at on a successful sync', async () => {
		const db = getDb();
		const conn = await create();
		await executeFolderGitMirrorSync(db, {
			connectionId: conn.id,
			teamId,
			trigger: 'manual',
			fullResync: true,
		});
		expect(syncToGitMirror).toHaveBeenCalled();
		const deliveries = await db
			.select({ status: gitMirrorDeliveries.status })
			.from(gitMirrorDeliveries)
			.where(eq(gitMirrorDeliveries.connectionId, conn.id));
		expect(deliveries.some((d) => d.status === 'success')).toBe(true);
		const [row] = await db
			.select({ lastSyncedAt: folderConnections.lastSyncedAt })
			.from(folderConnections)
			.where(eq(folderConnections.id, conn.id));
		expect(row!.lastSyncedAt).not.toBeNull();
	});

	it('auto-pauses after enough failures in the window', async () => {
		const db = getDb();
		const conn = await create();
		const n = config.publishingChannel.gitMirrorMinDeliveriesForAnalysis;
		for (let i = 0; i < n; i++) {
			await db
				.insert(gitMirrorDeliveries)
				.values({ connectionId: conn.id, teamId, trigger: 'auto', status: 'failed' });
		}
		await checkAndPauseGitMirrorConnection(db, conn.id);
		const [row] = await db
			.select({ enabled: folderConnections.enabled })
			.from(folderConnections)
			.where(eq(folderConnections.id, conn.id));
		expect(row!.enabled).toBe(false);
	});
});
