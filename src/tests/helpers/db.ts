/**
 * Test DB helpers — two usage modes:
 *
 * ── Mode A: Transaction-isolated (standard, ≥95 % of test files) ─────────────
 *
 *   import { useTestTransaction } from '../../../tests/helpers/db';
 *
 *   describe('MyService', () => {
 *     const { getDb } = useTestTransaction();
 *     it('does something', async () => { await myService(getDb(), …); });
 *   });
 *
 *   `useTestTransaction()` wraps the whole test file in a single BEGIN/ROLLBACK.
 *   Each test sees all data inserted by previous tests in the same file (shared
 *   file-level state), but the ROLLBACK at afterAll guarantees zero writes reach
 *   the dev DB.
 *
 * ── Mode B: Shared pool (race/concurrency tests, explicit opt-out) ────────────
 *
 *   Race-Tests need multiple real connections in parallel. Serialising them
 *   through a single connection would make them trivially pass even when broken.
 *   These files MUST use `getSharedTestDb()` and call `cleanupTeam()` in afterAll.
 *
 *   Opted-out files (do NOT add transaction isolation here):
 *     - src/lib/server/auth/magic-link.race.test.ts       (Promise.all × 10)
 *     - src/lib/server/services/collection-permissions.test.ts (concurrent upsert)
 *     - src/lib/server/services/email-change.test.ts      (conflict race)
 *     - src/lib/server/services/account-deletion.test.ts  (re-confirm race)
 */
import { beforeAll, afterAll } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow } from '#lib/server/db/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import type { ServiceActor } from '#lib/server/services/access-control.ts';

// ── Shared pool (Mode B) ──────────────────────────────────────────────────────

const TEST_DATABASE_URL =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

/** Underlying postgres.js pool — shared across all workers for Mode B tests. */
let _pool: ReturnType<typeof postgres> | null = null;
/** Drizzle instance wrapping the shared pool — for Mode B tests. */
let _sharedDb: ReturnType<typeof drizzle<typeof schema>> | null = null;

function getOrCreatePool() {
	if (!_pool) {
		// max:8 — enough headroom for vitest parallelism + race tests.
		_pool = postgres(TEST_DATABASE_URL, { max: 8 });
		_sharedDb = drizzle(_pool, { schema });
	}
	return { pool: _pool!, db: _sharedDb! };
}

/**
 * Returns a drizzle instance backed by the shared connection pool.
 *
 * Use this ONLY for race/concurrency tests that need multiple real connections.
 * For all other tests prefer `useTestTransaction()` — it leaves no data behind.
 *
 * Files that use this helper MUST call `cleanupTeam(teamId)` in afterAll.
 */
export function getSharedTestDb() {
	return getOrCreatePool().db;
}

/**
 * @deprecated Renamed to `getSharedTestDb()` for clarity. Kept as alias so
 * files not yet migrated to transaction isolation continue to work.
 */
export function getTestDb() {
	return getSharedTestDb();
}

export async function closeTestDb() {
	await _pool?.end();
	_pool = null;
	_sharedDb = null;
}

// ── Transaction isolation (Mode A) ───────────────────────────────────────────

/**
 * Wraps all queries in the caller's test file inside a single Postgres
 * transaction that is rolled back when `teardown()` is called.
 *
 * Strategy: drizzle's `.transaction()` callback is kept "hanging" via a
 * promise that resolves only when `teardown()` is called (with a rejection
 * that drizzle interprets as rollback). This means:
 *   - BEGIN fires immediately on the pool connection.
 *   - All queries inside the file share one connection → serialised,
 *     deterministic, no dirty-read surprises.
 *   - ROLLBACK fires at afterAll → zero rows written to the dev DB.
 *   - Nested `db.transaction()` calls inside services become Savepoints
 *     (drizzle handles this automatically for postgres.js).
 *
 * @returns `{ db, teardown }` — pass `db` to service functions; call
 *   `teardown()` in afterAll.
 */
export async function setupTestTransaction(): Promise<{
	db: DbOrTx;
	teardown: () => Promise<void>;
}> {
	const { db: poolDb } = getOrCreatePool();

	let resolveTx!: (tx: DbOrTx) => void;
	const txReady = new Promise<DbOrTx>((resolve) => {
		resolveTx = resolve;
	});

	let triggerRollback!: () => void;
	const rollbackSignal = new Promise<never>((_, reject) => {
		triggerRollback = () => reject(new Error('__test_rollback__'));
	});

	const txPromise = poolDb
		.transaction(async (tx) => {
			resolveTx(tx as unknown as DbOrTx);
			await rollbackSignal;
		})
		.catch((err: unknown) => {
			if (err instanceof Error && err.message === '__test_rollback__') return;
			throw err;
		});

	const db = await txReady;

	return {
		db,
		teardown: async () => {
			triggerRollback();
			await txPromise;
		},
	};
}

/**
 * Convenience wrapper around `setupTestTransaction` for top-level `describe`
 * blocks. Call it at the top of the describe block (outside any `it`):
 *
 *   const { getDb } = useTestTransaction();
 *
 * Registers `beforeAll` / `afterAll` hooks automatically. `getDb()` returns
 * the transaction-scoped drizzle instance once setup is complete.
 */
export function useTestTransaction() {
	let db!: DbOrTx;
	let teardown!: () => Promise<void>;

	beforeAll(async () => {
		({ db, teardown } = await setupTestTransaction());
	});

	afterAll(async () => {
		await teardown();
	});

	return { getDb: () => db };
}

// ── Seed helpers ──────────────────────────────────────────────────────────────

/**
 * Creates a minimal Team + User setup for a test.
 * Every call produces unique data via a timestamp suffix.
 *
 * The seed user is marked `isSystemAdmin: true` — the canonical bypass for
 * `assertResourceAccess` and `can()`. Tests that need fine-grained capability
 * assertions should create their own non-admin users.
 *
 * `users.role` is deliberately left NULL — ADR 0004 Phase 1.3 dropped it from
 * `SessionUser`; the column sticks around until v0.2.0 for external SQL consumers.
 *
 * When called from a Mode A test (transaction-isolated), pass the `db` returned
 * by `useTestTransaction().getDb()` so seed rows are part of the rolled-back tx.
 * When called from a Mode B test, pass `getSharedTestDb()` and clean up manually.
 */
export async function seedTestTeam(
	suffixOrDb: string | DbOrTx = Date.now().toString(),
	maybeDb?: DbOrTx
) {
	// Backwards-compat overload: old callers pass just a suffix string.
	// New callers pass (db, suffix) or (db) or just rely on useTestTransaction().
	let suffix: string;
	let db: DbOrTx;

	if (typeof suffixOrDb === 'string') {
		suffix = suffixOrDb;
		db = maybeDb ?? getSharedTestDb();
	} else {
		db = suffixOrDb;
		suffix = maybeDb !== undefined ? String(maybeDb) : Date.now().toString();
	}

	const team = firstRowOrThrow(
		await db
			.insert(schema.teams)
			.values({
				name: `Test Team ${suffix}`,
				slug: `test-team-${suffix}`,
			})
			.returning(),
		'seedTestTeam:team'
	);

	const user = firstRowOrThrow(
		await db
			.insert(schema.users)
			.values({
				email: `user-${suffix}@example.com`,
				name: `Test User ${suffix}`,
				teamId: team.id,
				isSystemAdmin: true,
			})
			.returning(),
		'seedTestTeam:user'
	);

	return { team, user, db };
}

/**
 * Deletes all test data for a team in correct FK order.
 *
 * Only needed for Mode B (race/concurrency) tests that use `getSharedTestDb()`.
 * Mode A tests (`useTestTransaction`) roll back automatically — cleanupTeam is
 * a no-op there and should not be called.
 */
export async function cleanupTeam(teamId: string) {
	const db = getSharedTestDb();

	await db.delete(schema.notifications).where(eq(schema.notifications.teamId, teamId));
	await db.delete(schema.apiKeys).where(eq(schema.apiKeys.teamId, teamId));
	await db.delete(schema.webhooks).where(eq(schema.webhooks.teamId, teamId));
	await db.delete(schema.invitations).where(eq(schema.invitations.teamId, teamId));

	// Remove group memberships before users + groups (FK order).
	const groupIds = await db
		.select({ id: schema.groups.id })
		.from(schema.groups)
		.where(eq(schema.groups.teamId, teamId));
	if (groupIds.length > 0) {
		await db.delete(schema.groupMemberships).where(
			inArray(
				schema.groupMemberships.groupId,
				groupIds.map((g) => g.id)
			)
		);
	}
	await db.delete(schema.groups).where(eq(schema.groups.teamId, teamId));

	const docIds = await db
		.select({ id: schema.documents.id })
		.from(schema.documents)
		.where(eq(schema.documents.teamId, teamId));

	if (docIds.length > 0) {
		const ids = docIds.map((d) => d.id);
		await db.delete(schema.documentTags).where(inArray(schema.documentTags.documentId, ids));
		await db.delete(schema.documentLinks).where(inArray(schema.documentLinks.sourceId, ids));
	}

	await db
		.delete(schema.collectionTags)
		.where(
			inArray(
				schema.collectionTags.collectionId,
				db
					.select({ id: schema.collections.id })
					.from(schema.collections)
					.where(eq(schema.collections.teamId, teamId))
			)
		);
	await db.delete(schema.tags).where(eq(schema.tags.teamId, teamId));

	const userIds = await db
		.select({ id: schema.users.id })
		.from(schema.users)
		.where(eq(schema.users.teamId, teamId));

	await db.delete(schema.documents).where(eq(schema.documents.teamId, teamId));
	await db.delete(schema.documentTemplates).where(eq(schema.documentTemplates.teamId, teamId));
	await db.delete(schema.collections).where(eq(schema.collections.teamId, teamId));

	if (userIds.length > 0) {
		const ids = userIds.map((u) => u.id);
		await db.delete(schema.sessions).where(inArray(schema.sessions.userId, ids));
		await db
			.delete(schema.webauthnCredentials)
			.where(inArray(schema.webauthnCredentials.userId, ids));
	}

	await db.delete(schema.users).where(eq(schema.users.teamId, teamId));
	await db.delete(schema.teams).where(eq(schema.teams.id, teamId));
}

// ── Actor helpers ─────────────────────────────────────────────────────────────

/**
 * Constructs a `ServiceActor` for tests. Defaults to a non-admin actor with
 * an empty capability set — pass `{ isSystemAdmin: true }` for system-pathway
 * tests, or `{ capabilities: ['document.create', ...] }` to grant specific caps.
 */
export function makeTestActor(opts: {
	userId: string;
	teamId: string;
	isSystemAdmin?: boolean;
	capabilities?: Capability[];
}): ServiceActor {
	return {
		userId: opts.userId,
		teamId: opts.teamId,
		isSystemAdmin: opts.isSystemAdmin ?? false,
		capabilities: new Set(opts.capabilities ?? []),
	};
}

/**
 * Test-only narrow-and-throw helper for the ubiquitous
 * `const [row] = await db.insert(...).returning()` pattern.
 */
export function takeFirst<T>(rows: readonly T[], context = 'test seed'): T {
	return firstRowOrThrow(rows, context);
}
