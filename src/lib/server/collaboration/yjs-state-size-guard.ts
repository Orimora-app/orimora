/**
 * Pure size-validation helper for Yjs state buffers (F-07-004).
 *
 * Extracted as a stand-alone module so the limit decision can be unit
 * tested without needing a live Hocuspocus server, a Postgres connection,
 * or a real Yjs document. The Database extension in `hocuspocus.ts` calls
 * this from inside `store()` to decide whether the incoming buffer is
 * persisted; a `false` result means the update is silently dropped on the
 * server while the constraint at the database layer (`yjs_documents_state_max_size`)
 * remains the second line of defence.
 *
 * Design choices:
 *
 *   - We accept either a `Buffer` or a `Uint8Array` because Hocuspocus
 *     documents the `state` field as `Uint8Array` even though the actual
 *     runtime value is a Node Buffer. Both expose `.byteLength`.
 *   - We never throw — that would close the WebSocket and kill all
 *     coediting users for one user's bad state. Instead the caller
 *     decides whether to log + drop (current default) or escalate.
 *   - `max <= 0` would mean "reject everything"; we treat <=0 as
 *     "validation disabled" so an operator can opt out via env var
 *     `COLLAB_MAX_YJS_STATE_BYTES=0`. The DB constraint stays in place
 *     regardless, providing the operator-immutable backstop.
 */

export interface YjsStateSizeCheck {
	ok: boolean;
	size: number;
	limit: number;
}

export function checkYjsStateSize(state: Uint8Array | Buffer, maxBytes: number): YjsStateSizeCheck {
	const size = state.byteLength;
	if (maxBytes <= 0) {
		return { ok: true, size, limit: maxBytes };
	}
	return { ok: size <= maxBytes, size, limit: maxBytes };
}
