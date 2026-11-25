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
import { mirrorYStateToDocumentContent } from '#lib/server/collaboration/hocuspocus.ts';
import { persistYState } from '#lib/server/collaboration/body-projection.ts';

/** Builds a no-listen Hocuspocus server whose persistence uses `db`. */
export function makeTestCollabServer(db: DbOrTx): Server {
	return new Server({
		debounce: 0,
		maxDebounce: 0,
		quiet: true,
		extensions: [
			new Database({
				fetch: (payload: fetchPayload) => loadCollabInitialState(db, payload.documentName),
				store: async (payload: storePayload) => {
					await persistYState(db, payload.documentName, Buffer.from(payload.state));
					await mirrorYStateToDocumentContent(db, payload.documentName, payload.document);
				},
			}),
		],
	});
}
