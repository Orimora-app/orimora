import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import {
	isGoogleOAuthConfigured,
	isOidcOAuthConfigured,
	isSmtpConfigured,
} from '#lib/server/config.ts';
import { getMailDeliveryStatus } from '#lib/server/email/delivery-status.ts';
import { hasAnyUser } from '#lib/server/services/users.ts';
import {
	FirstAccountRestrictedError,
	getFirstAccountMode,
} from '#lib/server/auth/account-creation.ts';
import { isSafeOAuthRedirectPath } from '#lib/server/auth/oauth-helpers.ts';
import {
	resolveOidcLoginProviderByEmail,
	resolveSamlLoginProviderByEmail,
} from '#lib/server/services/identity-providers.ts';
import { identityProviders } from '#lib/server/db/schema/index.ts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { sendMagicLink } from '#lib/server/services/auth/sendMagicLink.ts';
import { InfrastructureError } from '#lib/server/errors.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { recordAuthAttempt } from '#lib/server/observability/metrics.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { LOCALE_COOKIE_NAME } from '#lib/i18n-config.ts';
import type { Actions, PageServerLoad } from './$types';
import { APP_START_PATH } from '#lib/utils/start-preferences.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (locals.user) redirect(303, APP_START_PATH);
	const rawNext = url.searchParams.get('next');
	const oauthNext = rawNext && isSafeOAuthRedirectPath(rawNext) ? rawNext : null;
	const err = url.searchParams.get('error');
	const oauthErrorMap: Record<string, string> = {
		oauth_state: 'Your sign-in session expired. Please try again.',
		oauth_denied: 'Sign-in was cancelled.',
		oauth_failed: 'Sign-in failed. Please try again.',
		oauth_email:
			'We could not read an email address from that account. Try magic link or another sign-in method.',
		oauth_domain:
			'Your email domain is not permitted for that single sign-on provider. Contact your administrator.',
		registration_disabled:
			'Registration is currently closed. Please contact your administrator for an invitation.',
		first_account_restricted:
			'This instance has no account yet. The first account can only be created by its operator.',
		oauth_email_unverified:
			'That provider does not confirm your email address, so it cannot be used to sign in here.',
		identity_mismatch:
			'This account is linked to a different sign-in identity at that provider. Contact your administrator.',
		account_team_mismatch:
			'This account belongs to a different workspace than that single sign-on provider.',
	};
	const oauthErrorMessage = err ? (oauthErrorMap[err] ?? null) : null;

	// Surface the company-SSO (email-domain) entry point only when at least one
	// team has an enabled per-team provider (OIDC or SAML) configured.
	const [{ count } = { count: 0 }] = await locals.db
		.select({ count: sql<number>`count(*)::int` })
		.from(identityProviders)
		.where(
			and(
				inArray(identityProviders.type, ['oidc', 'saml']),
				eq(identityProviders.enabled, true)
			)
		);

	// Sign-in by mail needs a mail server. Without one the form says so
	// instead of pretending a link is on its way. A configured but unreachable
	// server is only reported while no account exists: then the visitor is the
	// operator, and no account can be inferred from the notice.
	let mailSignIn: 'available' | 'unconfigured' | 'unreachable' = isSmtpConfigured()
		? 'available'
		: 'unconfigured';
	const instanceEmpty = !(await hasAnyUser(locals.db));
	if (mailSignIn === 'available' && instanceEmpty) {
		if ((await getMailDeliveryStatus()) === 'unreachable') mailSignIn = 'unreachable';
	}

	// First start: say how the first account is created. Only the mode goes to
	// the client, never the address from INITIAL_ADMIN_EMAIL.
	const firstAccount = instanceEmpty ? await getFirstAccountMode(locals.db) : null;
	const firstStart: 'operator_only' | 'named_address' | null =
		firstAccount === null || firstAccount === 'operator_only'
			? firstAccount
			: firstAccount.mode;

	return {
		mailSignIn,
		firstStart,
		oauthGoogle: isGoogleOAuthConfigured(),
		oauthOidc: isOidcOAuthConfigured(),
		hasTeamSso: count > 0,
		oauthNext,
		oauthErrorMessage,
		oauthErrorCode: oauthErrorMessage ? err : null,
	};
};

const loginSchema = z.object({
	email: z.string().email('Please enter a valid email address').toLowerCase().trim(),
});

export const actions: Actions = {
	// Per-team SSO discovery: map the typed email's domain to a team's enabled
	// provider (SAML preferred, then OIDC) and redirect into the matching flow.
	// Domain → provider is org config, not an account secret, so a hit/miss here
	// reveals nothing about whether an account exists. Rate-limited all the same.
	checkSso: async ({ request, locals, url, getClientAddress }) => {
		const data = Object.fromEntries(await request.formData());
		const parsed = loginSchema.safeParse(data);
		if (!parsed.success) {
			return fail(400, {
				ssoError: parsed.error.issues[0]?.message ?? 'Invalid email',
				email: String(data.email ?? ''),
			});
		}
		const { email } = parsed.data;

		// M-5: email is the PRIMARY rate-limit key so a shared NAT (CGNAT — up to
		// hundreds of households per IPv4) cannot lock a whole office out of SSO
		// discovery; the IP bucket is only a coarse DoS guard at a higher threshold.
		// Both fail-closed (the IP check is skipped — and not incremented — once the
		// email bucket already blocks). Discovery leaks no account existence
		// (domain→provider is org config), so per-email limiting is safe.
		const emailLimit = await checkRateLimit(`sso-discover:email:${email}`, {
			max: 5,
			failClosed: true,
		});
		const ipLimit = emailLimit.allowed
			? await checkRateLimit(`sso-discover:ip:${getClientAddress()}`, {
					max: 30,
					failClosed: true,
				})
			: emailLimit;
		if (!emailLimit.allowed || !ipLimit.allowed) {
			return fail(429, {
				ssoError: 'Too many requests. Please wait a moment before trying again.',
				email,
			});
		}

		const saml = await resolveSamlLoginProviderByEmail(locals.db, email);
		const oidc = saml ? null : await resolveOidcLoginProviderByEmail(locals.db, email);
		if (!saml && !oidc) {
			return fail(404, {
				ssoError:
					'No single sign-on is configured for this email domain. Use the magic link below or another method.',
				email,
			});
		}

		const rawNext = url.searchParams.get('next');
		const nextQs =
			rawNext && isSafeOAuthRedirectPath(rawNext)
				? `&next=${encodeURIComponent(rawNext)}`
				: '';
		const base = saml ? '/auth/saml/login' : '/auth/oidc';
		redirect(303, `${base}?login_hint=${encodeURIComponent(email)}${nextQs}`);
	},

	// Named (not `default`) because this page also has the `checkSso` action —
	// SvelteKit forbids mixing a default action with named ones.
	magicLink: async ({ request, locals, cookies, getClientAddress }) => {
		const data = Object.fromEntries(await request.formData());
		const parsed = loginSchema.safeParse(data);

		if (!parsed.success) {
			return fail(400, {
				error: parsed.error.issues[0]?.message ?? 'Invalid email',
				email: String(data.email ?? ''),
			});
		}

		const { email } = parsed.data;
		// No mail server, no link: answer honestly instead of with the generic
		// success. This is a property of the instance, not of the address.
		if (!isSmtpConfigured()) {
			return fail(503, { mailUnavailable: true, email });
		}

		const clientIp = getClientAddress();

		// Rate limit: 5 magic links per IP per minute. Auth path → fail-closed
		// on Redis-down (F-03-012) so a Redis blip cannot turn this into an
		// unrate-limited magic-link spammer endpoint.
		const { allowed } = await checkRateLimit(`magic-link:ip:${clientIp}`, {
			max: 5,
			failClosed: true,
		});
		if (!allowed) {
			return fail(429, {
				error: 'Too many requests. Please wait a moment before trying again.',
				email,
			});
		}

		// Rate limit: 3 per email per 10 minutes — same fail-closed policy as
		// the IP bucket above.
		const emailLimit = await checkRateLimit(`magic-link:email:${email}`, {
			max: 3,
			window: 600,
			failClosed: true,
		});
		if (!emailLimit.allowed) {
			return fail(429, {
				error: 'A sign-in link was already sent. Please check your email or wait 10 minutes.',
				email,
			});
		}

		const locale = cookies.get(LOCALE_COOKIE_NAME) ?? 'en';
		try {
			// Carry a safe internal deep link through the email round-trip (hidden
			// form field — `action="?/magicLink"` drops the page query string).
			// Re-validated here AND at /verify: defense in depth against tampering.
			const rawNext = String(data.next ?? '');
			const next = rawNext && isSafeOAuthRedirectPath(rawNext) ? rawNext : null;
			await sendMagicLink({ db: locals.db }, { email, locale, next });
			recordAuthAttempt('magic_link', 'success');
		} catch (err) {
			recordAuthAttempt('magic_link', 'failure');
			if (err instanceof FirstAccountRestrictedError) {
				// No account exists yet. Without INITIAL_ADMIN_EMAIL no address gets
				// a link, which is a property of the instance and said plainly. With
				// the variable set, every address gets the generic success below, so
				// the form cannot confirm a guess of the named address.
				if (err.reason === 'operator_only') {
					return fail(403, { firstAccountScriptOnly: true, email });
				}
				return { success: true, email };
			}
			if (err instanceof InfrastructureError) {
				// H-1: DB/Redis down — escalate to the tracker (fatal) instead of
				// swallowing it, and answer honestly. A neutral 503 reveals nothing
				// about account existence, so enumeration protection is preserved.
				getErrorTracker().captureException(err, {
					level: 'fatal',
					transaction: 'auth.magicLink',
					tags: { subsystem: err.subsystem },
				});
				return fail(503, {
					error: 'Sign-in is temporarily unavailable. Please try again shortly.',
					email,
				});
			}
			// Non-infra (e.g. a template/i18n bug): track at error level, but keep
			// enumeration protection by falling through to the generic success below.
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'auth.magicLink',
			});
		}

		// Always return success to prevent email enumeration (non-infra cases only).
		return { success: true, email };
	},
};
