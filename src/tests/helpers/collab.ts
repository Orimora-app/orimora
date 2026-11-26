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
import {
	forgetUnloadedDocument,
	storeCollabDocument,
} from '#lib/server/collaboration/collab-store.ts';
import { collabAuthorHooks } from '#lib/server/collaboration/collab-authors.ts';

/**
 * Builds a Hocuspocus server whose persistence uses `db`. It listens only when
 * the test calls `listen()` (on a free port). `debounce` (ms) delays stores like
 * production does; by default they run at once. `authenticate` turns a
 * connection's token into its context (production: the session's user).
 */
export function makeTestCollabServer(
	db: DbOrTx,
	opts: { debounce?: number; authenticate?: (token: string) => Record<string, unknown> } = {}
): Server {
	const debounce = opts.debounce ?? 0;
	const authenticate = opts.authenticate;
	return new Server({
		port: 0,
		stopOnSignals: false,
		debounce,
		maxDebounce: debounce,
		quiet: true,
		...(authenticate
			? { onAuthenticate: async ({ token }: { token: string }) => authenticate(token) }
			: {}),
		onChange: collabAuthorHooks.onChange,
		afterUnloadDocument: forgetUnloadedDocument,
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
