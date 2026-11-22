import { emailT } from './translations';
import { wrapEmailLayout, emailButton } from './layout';

/**
 * Security notices mailed to an account about a change someone else made to it.
 * Kept apart from `index.ts`, which holds the transport and the older templates.
 */

interface SecurityNoticeOptions {
	userName: string;
	/** Where the recipient reviews the account: the security settings. */
	securityUrl: string;
	locale: string;
	brandColor?: string | null;
	logoUrl?: string | null;
}

/**
 * Tells a member that an admin removed their second factor (TOTP and backup
 * codes). Sent on every admin reset: a reset the member did not ask for is the
 * first step of a takeover by someone who controls an admin account or the
 * member's mailbox, and this mail is how the member learns of it.
 */
export function renderMfaResetNotificationEmail(opts: SecurityNoticeOptions): {
	subject: string;
	html: string;
	text: string;
} {
	const { userName, securityUrl, locale, brandColor, logoUrl } = opts;
	const p = { userName };
	const subject = emailT(locale, 'mfa_reset_notif_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'mfa_reset_notif_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 16px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'mfa_reset_notif_body', p)}</p>
		<p style="color:#4a5568;margin:0 0 16px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'mfa_reset_notif_action')}</p>
		${emailButton(securityUrl, emailT(locale, 'mfa_reset_notif_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'mfa_reset_notif_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'mfa_reset_notif_heading')}\n\n${emailT(locale, 'mfa_reset_notif_body', p, 'text')}\n\n${emailT(locale, 'mfa_reset_notif_action')}\n${securityUrl}\n\n${emailT(locale, 'mfa_reset_notif_footer')}`;
	return { subject, html, text };
}
