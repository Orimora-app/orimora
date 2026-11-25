import { createMagicLink, buildMagicLinkUrl } from '#lib/server/auth/magic-link.ts';
import { renderMagicLinkEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import {
	assertFirstAccountAllowed,
	FirstAccountRestrictedError,
} from '#lib/server/auth/account-creation.ts';
import { InfrastructureError } from '#lib/server/errors.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

export interface SendMagicLinkDeps {
	db: DbOrTx;
	/** Injectable for tests; defaults to the real queue producer. */
	queueEmail?: typeof queueEmail;
}

export interface SendMagicLinkInput {
	email: string;
	locale: string;
	brandColor?: string | null;
	/** Safe internal path to resume after sign-in (validated by the caller). */
	next?: string | null;
}

/**
 * Use-case (M-3): dispatch a magic-link sign-in email — create the token (DB),
 * render the email (i18n), enqueue it (Redis/BullMQ). One business operation,
 * callable from a route, a job, a CLI, or a test without HTTP.
 *
 * Infrastructure failures are classified as {@link InfrastructureError} so the
 * route boundary escalates them to the tracker and answers honestly with a 503
 * (closing H-1). A template/i18n bug propagates as-is (non-infra), so the caller
 * can keep enumeration protection (generic success) for that case.
 *
 * While no account exists, a link is mailed only to the address the
 * first-account rule allows; any other address gets no token and no mail.
 *
 * @throws {FirstAccountRestrictedError} no account exists and this address may
 *         not create the first one.
 */
export async function sendMagicLink(
	deps: SendMagicLinkDeps,
	input: SendMagicLinkInput
): Promise<void> {
	const enqueue = deps.queueEmail ?? queueEmail;

	let token: string;
	try {
		await assertFirstAccountAllowed(deps.db, input.email);
		token = await createMagicLink(deps.db, input.email);
	} catch (err) {
		if (err instanceof FirstAccountRestrictedError) throw err;
		throw new InfrastructureError('db', { cause: err });
	}

	// Rendering is pure/i18n — a failure here is a code/template bug, not infra,
	// so it is intentionally NOT wrapped and propagates as a non-infra error.
	const { subject, html, text } = renderMagicLinkEmail(
		buildMagicLinkUrl(token, input.next ?? null),
		input.locale,
		input.brandColor
	);

	try {
		await enqueue(input.email, subject, html, text);
	} catch (err) {
		throw new InfrastructureError('redis', { cause: err });
	}
}
