/**
 * Owner-side authorization for MCP tools (A3-H-14).
 *
 * A key acts as its owner. The key's access map only narrows what the owner
 * may do: for an unrestricted key it covers everything in the team. A tool
 * that touches a document therefore checks the owner as well as the map.
 * Tools that go through an actor-taking service get that check there; this
 * helper is for the ones that do not.
 */
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	AccessDeniedError,
	assertResourceAccess,
	type ServiceActor,
} from '#lib/server/services/access-control.ts';
import { toolError } from '#lib/server/mcp/tool-envelopes.ts';

/**
 * `null` when the key's owner may write `documentId`, otherwise the tool
 * error to return. Not readable and not writable look the same to the caller.
 */
export async function ownerWriteRefusal(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string
): Promise<ReturnType<typeof toolError> | null> {
	try {
		await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
			capability: 'document.create',
		});
		return null;
	} catch (err) {
		if (err instanceof AccessDeniedError) return toolError('Document not found');
		throw err;
	}
}
