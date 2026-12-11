/**
 * Transport side of API-key management: what a JSON route needs before and
 * after calling a use case in `services/api-key-management.ts`.
 *
 * Kept apart from the service because both concerns are about the request,
 * not about keys: who is signed in with a browser session and has re-verified,
 * and which HTTP status a refusal becomes.
 */
import { error, type RequestEvent } from '@sveltejs/kit';
import { fail, mapAppError, requireAuth, toServiceActor } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import {
	mayManageKeys,
	type KeyChangeRefusal,
	type KeyManagementContext,
} from '#lib/server/services/api-key-management.ts';

/**
 * The caller as a key manager. Keys are managed from a browser session only
 * (a key never manages keys), so this throws 401 for API-key callers.
 *
 * `reverify` (E2.6): widening or creating a credential needs a recent step-up;
 * the 403 carries `code: 'step_up_required'` for the client to act on.
 * Revoking only narrows and passes `reverify: false`.
 */
export async function requireKeyManagementContext(
	event: RequestEvent,
	options: { reverify: boolean }
): Promise<KeyManagementContext> {
	requireAuth(event);
	const actor = toServiceActor(event);
	// Before the step-up: nobody re-verifies for an action they may not take.
	if (!mayManageKeys(actor)) throw error(403, 'Insufficient permissions');
	if (options.reverify) await requireStepUp(event);
	return { actor, ipAddress: event.getClientAddress() };
}

/**
 * Runs a use case and answers for it: `done` builds the success answer, a
 * refusal becomes its status, a classified error goes through `mapAppError`.
 */
export async function answerKeyChange<Done extends { ok: true }>(
	event: RequestEvent,
	change: () => Promise<Done | { ok: false; refusal: KeyChangeRefusal }>,
	done: (result: Done) => Response
): Promise<Response> {
	try {
		const result = await change();
		return result.ok ? done(result) : keyChangeRefused(result.refusal);
	} catch (err) {
		const mapped = mapAppError(err, event);
		if (mapped) return fail(mapped.message, mapped.status);
		throw err;
	}
}

/** The JSON answer for a change the service did not make. */
export function keyChangeRefused(refusal: KeyChangeRefusal): Response {
	switch (refusal.reason) {
		case 'key_not_found':
			return fail('API key not found', 404);
		case 'share_token':
			return fail('A folder-share token is managed with its share', 409);
		case 'collection_not_in_team':
			return fail(
				`Collection IDs not found in your team: ${refusal.collectionIds.join(', ')}`,
				400
			);
		case 'collection_not_allowed':
			return fail('Cannot grant API-key access to a collection you cannot access', 403);
		case 'document_not_found':
			return fail('Document not found', 404);
		case 'no_collections':
			return fail('Select at least one collection', 400);
	}
}
