import { drizzle } from 'drizzle-orm/postgres-js';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { config } from '../config';
import { logger } from '../logger';

let client: ReturnType<typeof postgres> | null = null;
let _db: ReturnType<typeof drizzle<typeof schema>> | null = null;

/**
 * Returns the singleton DB instance.
 * Lazy-initialized to avoid connecting during build/test setup.
 */
export function getDb() {
	if (!_db) {
		try {
			client = postgres(config.databaseUrl);
			_db = drizzle(client, { schema });
			logger.info('Database connection established');
		} catch (err) {
			logger.error('Failed to connect to database', { error: err });
			throw err;
		}
	}
	return _db;
}

/**
 * The singleton database handle (top-level connection). Exposes `$client` for
 * direct postgres-js access (e.g. `LISTEN`/`NOTIFY`, `pg_dump` helpers).
 *
 * Use this when you specifically need the connection (transactions, raw SQL,
 * advisory locks). For service functions that should also work inside a
 * `db.transaction(async (tx) => { ... })` block, prefer `DbOrTx`.
 */
export type DB = ReturnType<typeof getDb>;

/**
 * Looser DB type that accepts BOTH the top-level `DB` and an in-transaction
 * `tx` handle (which lacks `$client`). Service functions that are designed to
 * run either standalone or inside a parent transaction MUST use `DbOrTx` for
 * their `db` parameter — using `DB` would force callers out of transactions.
 *
 * This is the canonical type for the local `Db` alias used in
 * `src/lib/server/services/*.ts` (replaces the older
 * `type Db = PostgresJsDatabase<typeof schema>` declarations duplicated per
 * file). Behaviour is identical to the old per-file alias.
 */
export type DbOrTx = PostgresJsDatabase<typeof schema>;

/**
 * Thrown by `firstRowOrThrow` when an INSERT/UPDATE/DELETE-RETURNING query
 * unexpectedly produced zero rows. This is a `noUncheckedIndexedAccess`
 * (F-12-009) follow-up: instead of letting `[row] = await db.insert(...)
 * .returning()` silently leak `undefined` into the caller's type system,
 * we surface the impossible-state-error loud and early.
 *
 * In practice an INSERT either succeeds (≥ 1 row returned) or throws a
 * Postgres-side constraint violation. This error fires for the in-between
 * "succeeded with no rows" case which would indicate a corrupted client,
 * pooler-replay bug, or a DML statement returning zero rows because of a
 * silently-applied `WHERE` clause.
 */
export class RowExpectedError extends Error {
	constructor(public readonly context: string) {
		super(`Expected at least one row from "${context}" but the query returned none.`);
		this.name = 'RowExpectedError';
	}
}

/**
 * Strict-narrow helper for the common `[row] = await db.x(...).returning()`
 * pattern. Returns the first row as `T` (not `T | undefined`) and throws
 * `RowExpectedError` when the input is empty. Use this in service code where
 * the row is required for correctness — the `context` argument is purely for
 * the error message and stack-trace forensics.
 *
 * Do NOT use this on UPDATE/SELECT-RETURNING patterns where zero rows is a
 * legitimate "not found" branch; for those, keep the `[row] = …; if (!row)
 * return null` shape and let the type system enforce the optional handling.
 */
export function firstRowOrThrow<T>(rows: readonly T[], context: string): T {
	const row = rows[0];
	if (row === undefined) throw new RowExpectedError(context);
	return row;
}

export { schema };
