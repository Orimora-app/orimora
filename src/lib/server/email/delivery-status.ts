/**
 * Can this instance deliver mail right now?
 *
 * Sign-in is by magic link, so an instance without working mail cannot be
 * entered for the first time (unless SSO is configured). `isSmtpConfigured()`
 * only looks at the configuration; this adds a cached live probe so the login
 * page and the startup log can say what is wrong instead of claiming a link
 * was sent.
 */
import { isSmtpConfigured } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { verifySmtpConnection } from './index';

export type MailDeliveryStatus = 'ok' | 'unconfigured' | 'unreachable';

/** A probe opens a connection (up to the transport timeout), so reuse its result briefly. */
const PROBE_TTL_MS = 60_000;

export interface MailDeliveryDeps {
	configured: () => boolean;
	verify: () => Promise<{ ok: true } | { ok: false; error: string }>;
	now: () => number;
}

const defaultDeps: MailDeliveryDeps = {
	configured: isSmtpConfigured,
	verify: verifySmtpConnection,
	now: Date.now,
};

let lastProbe: { status: 'ok' | 'unreachable'; at: number } | null = null;

/** Test hook: forget the cached probe. */
export function resetMailDeliveryStatusCache(): void {
	lastProbe = null;
}

export async function getMailDeliveryStatus(
	deps: MailDeliveryDeps = defaultDeps
): Promise<MailDeliveryStatus> {
	if (!deps.configured()) return 'unconfigured';
	const now = deps.now();
	if (lastProbe && now - lastProbe.at < PROBE_TTL_MS) return lastProbe.status;
	const result = await deps.verify();
	lastProbe = { status: result.ok ? 'ok' : 'unreachable', at: now };
	return lastProbe.status;
}

/**
 * One line in the startup log when mail cannot be delivered, so an operator
 * who cannot sign in finds the reason where they look first.
 */
export async function reportMailDeliveryAtStartup(
	deps: MailDeliveryDeps = defaultDeps
): Promise<MailDeliveryStatus> {
	const status = await getMailDeliveryStatus(deps);
	if (status === 'unconfigured') {
		logger.warn(
			'No mail server configured: sign-in links, invitations and notifications cannot be sent. ' +
				'Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM, or configure single sign-on. ' +
				'Without one of the two, nobody can sign in for the first time.'
		);
	} else if (status === 'unreachable') {
		logger.error(
			'The configured mail server cannot be reached: sign-in links will not arrive. ' +
				'Check SMTP_HOST, SMTP_PORT and the credentials (details in the "SMTP verification failed" entry above).'
		);
	}
	return status;
}
