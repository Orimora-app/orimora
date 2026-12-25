import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { verifyAndSavePasskey } from '#lib/server/services/webauthn.ts';
import {
	consumeChallenge,
	WebAuthnStoreUnavailable,
} from '#lib/server/services/webauthn-challenge-store.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const schema = z.object({
	response: z.record(z.string(), z.unknown()),
	name: z.string().max(100).optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	// A3-M-6: gate factor enrollment (mirrors registrationOptions).
	await requireStepUp(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Invalid input');
	}

	let challenge: string | null;
	try {
		challenge = await consumeChallenge(`reg:${user.id}`);
	} catch (err) {
		if (err instanceof WebAuthnStoreUnavailable) {
			logger.error('Passkey registration aborted: challenge store down', {
				userId: user.id,
			});
			return fail(
				'Passkey registration temporarily unavailable. Please try again shortly.',
				503
			);
		}
		throw err;
	}

	if (!challenge) {
		return fail('Registration challenge expired or not found. Please try again.', 400);
	}

	try {
		const result = await verifyAndSavePasskey(
			event.locals.db,
			user.id,
			challenge,
			parsed.data.response,
			parsed.data.name
		);

		// F-06-001: audit trail for passkey registration. Auth-material change
		// (new credential bound to the account) — must be detectable in forensics.
		await auditBestEffort(event.locals.db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'passkey.register',
			resourceType: 'passkey',
			// Not `resourceId`: that column is a uuid, a credential id is not.
			metadata: { credentialId: result.credentialId, name: parsed.data.name ?? null },
			ipAddress: auditClientAddress(event),
		});

		return ok({ credentialId: result.credentialId });
	} catch (err) {
		return fail(err instanceof Error ? err.message : 'Registration failed', 400);
	}
};
