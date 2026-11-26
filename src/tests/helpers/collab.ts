/**
 * Test helper: a throwaway Hocuspocus server bound to a specific db connection
 * (typically a `useTestTransaction` tx). Lets the Body-Command Port's real
 * `openDirectConnection` → Database-extension → store path run under rollback
 * isolation, without the global singleton's committed `getDb()` coupling.
 *
 * See `audit/2026-06-27-mcp-collab-write-yjs-design.md` (solution E): the only
 * injected boundary is the db connection — the openDirectConnection /
 * updateYFragment / dual-flush wiring under test is identical to production.
 */
import { Server } from '@hocuspocus/server';
import type { fetchPayload, storePayload } from '@hocuspocus/server';
import { Database } from '@hocuspocus/extension-database';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { loadCollabInitialState } from '#lib/server/collaboration/collab-load.ts';
import { storeCollabDocument } from '#lib/server/collaboration/collab-store.ts';
import { collabAuthorHooks } from '#lib/server/collaboration/collab-authors.ts';

/** Builds a no-listen Hocuspocus server whose persistence uses `db`. */
/**
 * `debounce` (ms) delays stores like production does; by default they run at once.
 */
export function makeTestCollabServer(db: DbOrTx, opts: { debounce?: number } = {}): Server {
	const debounce = opts.debounce ?? 0;
	return new Server({
		debounce,
		maxDebounce: debounce,
		quiet: true,
		onChange: collabAuthorHooks.onChange,
		afterUnloadDocument: collabAuthorHooks.afterUnloadDocument,
		extensions: [
			new Database({
				fetch: (payload: fetchPayload) => loadCollabInitialState(db, payload.documentName),
				// The production store hook, not a rebuild of it.
				store: async (payload: storePayload) => {
					await storeCollabDocument(db, payload);
				},
			}),
		],
	});
}
