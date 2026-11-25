import type { RequestHandler } from '@sveltejs/kit';
import QRCode from 'qrcode';
import { requireAuth, ok, fail } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { startEnrollment, MfaError } from '#lib/server/services/mfa.ts';

/**
 * Begins TOTP enrollment (E2.5): stores an unconfirmed secret and returns the
 * otpauth URI, a QR data-URL (rendered here, transient — never persisted to
 * disk) and the base32 secret for manual entry. Confirm via mfa.enrollConfirm.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	// A3-L-3: enrolling a factor is sensitive — a hijacked session must re-verify
	// before binding a new TOTP secret (mirrors passkey registration, A3-M-6).
	// Soft-gate: a user with no existing factor passes (the first factor cannot be
	// step-up-protected); a user who already holds a factor must re-verify.
	await requireStepUp(event);
	try {
		const { uri, secret } = await startEnrollment(event.locals.db, user.id, user.email);
		const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
		return ok({ uri, qr, secret });
	} catch (err) {
		if (err instanceof MfaError) return fail(err.message, 409);
		throw err;
	}
};
