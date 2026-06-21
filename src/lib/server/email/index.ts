import nodemailer from 'nodemailer';
import { config } from '../config';
import { logger } from '../logger';
import { pseudonymiseEmailForLogs } from '../auth/log-pii';
import { emailT, escapeHtml } from './translations';
import { wrapEmailLayout, emailButton } from './layout';
import { renderNotifyTemplate, type NotifyTemplate } from '$lib/server/services/notify-templates';

let _transporter: nodemailer.Transporter | null = null;

/**
 * SMTP-Transport-Configuration (closes F-20-001, F-20-003, F-20-008).
 *
 * Defense-in-Depth gegen drei Klassen von SMTP-Problemen:
 *
 * 1. **STARTTLS-Downgrade-Attack** (F-20-001 P1): `requireTLS: true` zwingt
 *    den Client beim Connect zu STARTTLS — schlägt der Handshake fehl, bricht
 *    die Verbindung ab statt im Klartext zu senden. Ohne diesen Flag könnte
 *    ein On-Path-Attacker die STARTTLS-Capability aus dem EHLO-Response
 *    strippen → SMTP-Auth-Credentials + Mail-Body (Magic-Link, Email-Change,
 *    Account-Deletion-Token) fließen unverschlüsselt durchs Internet.
 *    Localhost (Mailpit) ist ausgenommen weil Mailpit kein TLS spricht;
 *    port 465 ist Implicit-TLS und braucht kein zusätzliches `requireTLS`.
 *
 * 2. **Worker-Hang bei SMTP-Outage** (F-20-003 P2): nodemailer-Defaults sind
 *    effektiv unlimited für Connect/Greeting/Socket-Lifetime. Bei einem
 *    hängenden SMTP-Server blockiert ein einzelner Email-Job potentiell
 *    stundenlang einen BullMQ-Worker-Slot → globaler Mail-Versand stockt.
 *    Drei Timeouts decken die unterschiedlichen Stages ab.
 *
 * 3. **Connection-Overhead bei Bulk-Sends** (F-20-008 P3): ohne Pool macht
 *    nodemailer pro Mail Connect+STARTTLS+AUTH+QUIT — ~150ms pro Send bei
 *    AWS-SES. Bei `notifyMany` an 50 Team-Mitglieder vermeidbare 7.5s
 *    Latenz. `pool: true` hält bis zu 5 parallele Connections offen,
 *    `maxMessages` rotiert sie nach 100 Sends (gegen lang lebende stale-
 *    Connections die Provider gerne droppen).
 */
function getTransporter(): nodemailer.Transporter {
	if (!_transporter) {
		const isLocalSmtp = config.smtp.host === 'localhost' || config.smtp.host === '127.0.0.1';
		const isImplicitTls = config.smtp.port === 465;
		_transporter = nodemailer.createTransport({
			host: config.smtp.host,
			port: config.smtp.port,
			secure: isImplicitTls,
			// F-20-001: STARTTLS-Enforcement außerhalb von local-dev (Mailpit).
			requireTLS: !isImplicitTls && !isLocalSmtp,
			// F-20-003: Timeouts gegen Worker-Hang bei Provider-Outages.
			connectionTimeout: 10_000,
			greetingTimeout: 10_000,
			socketTimeout: 30_000,
			// F-20-008: Connection-Pool für Bulk-Sends (notifyMany).
			pool: true,
			maxConnections: 5,
			maxMessages: 100,
			auth: config.smtp.user
				? { user: config.smtp.user, pass: config.smtp.password }
				: undefined,
		});
	}
	return _transporter;
}

/**
 * Closes the shared SMTP transporter. Used by graceful-shutdown handlers
 * to drain the connection pool before process exit (F-20-008 follow-up).
 *
 * Idempotent — safe to call multiple times. Re-creates the transporter on
 * the next `sendEmail` call if needed.
 */
export function closeTransporter(): void {
	if (_transporter) {
		_transporter.close();
		_transporter = null;
	}
}

/**
 * EC-4: live SMTP connectivity probe (connect + greeting + auth, no mail sent).
 * Backs the admin "test SMTP" action. Unlike `isSmtpConfigured()` (config
 * presence) this proves the server actually accepts a connection with the
 * given credentials. Never throws — returns a typed result for the route.
 */
export async function verifySmtpConnection(): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		await getTransporter().verify();
		return { ok: true };
	} catch (err) {
		logger.warn('SMTP verification failed', { error: err });
		return {
			ok: false,
			error: err instanceof Error ? err.message : 'SMTP verification failed',
		};
	}
}

export interface SendEmailOptions {
	to: string;
	subject: string;
	html: string;
	text?: string;
}

export async function sendEmail(options: SendEmailOptions): Promise<void> {
	const { to, subject, html, text } = options;
	try {
		await getTransporter().sendMail({
			from: config.smtp.from,
			to,
			subject,
			html,
			text,
		});
		logger.info('Email sent', { toHash: pseudonymiseEmailForLogs(to), subject });
	} catch (err) {
		logger.error('Failed to send email', {
			toHash: pseudonymiseEmailForLogs(to),
			subject,
			error: err,
		});
		throw err;
	}
}

interface EmailBranding {
	locale: string;
	brandColor?: string | null;
	logoUrl?: string | null;
}

type EmailResult = { subject: string; html: string; text: string };

// ── Magic Link ──────────────────────────────────────────────

export function renderMagicLinkEmail(
	link: string,
	locale: string = 'en',
	brandColor?: string | null
): EmailResult {
	const subject = emailT(locale, 'magic_link_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'magic_link_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'magic_link_body')}</p>
		${emailButton(link, emailT(locale, 'magic_link_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'magic_link_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, hidePreferences: true });
	const text = `${emailT(locale, 'magic_link_heading')}\n\n${emailT(locale, 'magic_link_body')}\n\n${link}\n\n${emailT(locale, 'magic_link_footer')}`;
	return { subject, html, text };
}

// ── Welcome ─────────────────────────────────────────────────

export function renderWelcomeEmail(
	opts: {
		userName: string;
		teamName: string;
	} & EmailBranding
): EmailResult {
	const { userName, teamName, locale, brandColor, logoUrl } = opts;
	const p = { userName, teamName };
	const homeUrl = `${config.appUrl}/home`;
	const subject = emailT(locale, 'welcome_subject', p, 'text');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'welcome_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'welcome_body', p)}</p>
		${emailButton(homeUrl, emailT(locale, 'welcome_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'welcome_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'welcome_heading')}\n\n${emailT(locale, 'welcome_body', p, 'text')}\n\n${homeUrl}\n\n${emailT(locale, 'welcome_footer')}`;
	return { subject, html, text };
}

// ── Invite ──────────────────────────────────────────────────

export function renderInviteEmail(
	opts: {
		inviterName: string;
		teamName: string;
		inviteUrl: string;
	} & EmailBranding
): EmailResult {
	const { inviterName, teamName, inviteUrl, locale, brandColor, logoUrl } = opts;
	const p = { inviterName, teamName };
	const subject = emailT(locale, 'invite_subject', p, 'text');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'invite_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'invite_body', p)}</p>
		${emailButton(inviteUrl, emailT(locale, 'invite_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'invite_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'invite_heading')}\n\n${emailT(locale, 'invite_body', p, 'text')}\n\n${inviteUrl}\n\n${emailT(locale, 'invite_footer')}`;
	return { subject, html, text };
}

// ── Invite Reminder ─────────────────────────────────────────

export function renderInviteReminderEmail(
	opts: {
		teamName: string;
		inviterName: string;
		inviteUrl: string;
	} & EmailBranding
): EmailResult {
	const { teamName, inviterName, inviteUrl, locale, brandColor, logoUrl } = opts;
	const p = { inviterName, teamName };
	const subject = emailT(locale, 'invite_reminder_subject', p, 'text');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'invite_reminder_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'invite_reminder_body', p)}</p>
		${emailButton(inviteUrl, emailT(locale, 'invite_reminder_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'invite_reminder_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'invite_reminder_heading')}\n\n${emailT(locale, 'invite_reminder_body', p, 'text')}\n\n${inviteUrl}\n\n${emailT(locale, 'invite_reminder_footer')}`;
	return { subject, html, text };
}

// ── Email Change ────────────────────────────────────────────

export function renderEmailChangeEmail(
	opts: {
		userName: string;
		confirmUrl: string;
	} & EmailBranding
): EmailResult {
	const { userName, confirmUrl, locale, brandColor, logoUrl } = opts;
	const p = { userName };
	const subject = emailT(locale, 'email_change_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'email_change_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'email_change_body', p)}</p>
		${emailButton(confirmUrl, emailT(locale, 'email_change_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'email_change_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'email_change_heading')}\n\n${emailT(locale, 'email_change_body', p, 'text')}\n\n${confirmUrl}\n\n${emailT(locale, 'email_change_footer')}`;
	return { subject, html, text };
}

// ── Email Change Authorise (sent to the OLD/current address) ─

/**
 * EC-1: renders the AUTHORISATION email sent to the user's CURRENT address when
 * an email change is requested. This is the security pivot of the dual-confirm
 * flow — the change cannot apply unless the old mailbox approves it here, so a
 * hijacked session alone can't re-bind the account. It doubles as an early
 * warning (a "reject" link is included), unlike the post-hoc notification which
 * only fires after the change already happened.
 */
export function renderEmailChangeAuthorizeEmail(
	opts: {
		userName: string;
		newEmail: string;
		authorizeUrl: string;
		rejectUrl: string;
	} & EmailBranding
): EmailResult {
	const { userName, newEmail, authorizeUrl, rejectUrl, locale, brandColor, logoUrl } = opts;
	const p = { userName, newEmail };
	const subject = emailT(locale, 'email_change_authorize_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'email_change_authorize_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'email_change_authorize_body', p)}</p>
		${emailButton(authorizeUrl, emailT(locale, 'email_change_authorize_cta'), brandColor)}
		<p style="margin:20px 0 0;line-height:1.5;"><a href="${rejectUrl}" style="color:#dc2626;font-size:14px;">${emailT(locale, 'email_change_authorize_reject')}</a></p>
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'email_change_authorize_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'email_change_authorize_heading')}\n\n${emailT(locale, 'email_change_authorize_body', p, 'text')}\n\n${emailT(locale, 'email_change_authorize_cta')}: ${authorizeUrl}\n\n${emailT(locale, 'email_change_authorize_reject')} ${rejectUrl}\n\n${emailT(locale, 'email_change_authorize_footer')}`;
	return { subject, html, text };
}

// ── Email Changed (notification to PREVIOUS address) ───────

/**
 * Renders the security-notification email sent to the user's PREVIOUS
 * address right after a successful email-change confirmation.
 *
 * Closes F-01-003 (P0 — Account-Takeover-Vector): without this, an attacker
 * who briefly hijacks an account (stolen session cookie, leaked OAuth
 * token, shared device) can swap the email to one they control and the
 * legitimate owner is never notified — they only discover the takeover
 * when they try to log in. Always sending this notification gives the
 * legitimate owner an immediate signal, which is the standard mitigation
 * pattern (Google, GitHub, Stripe et al. all do this).
 */
export function renderEmailChangedNotificationEmail(
	opts: {
		userName: string;
		previousEmail: string;
		newEmail: string;
		supportUrl: string;
	} & EmailBranding
): EmailResult {
	const { userName, previousEmail, newEmail, supportUrl, locale, brandColor, logoUrl } = opts;
	// `emailT` escapes its own placeholder values now (closes F-14-001); the
	// only manual escape we still need is for `previousEmail`/`newEmail`
	// which we render directly into the HTML body below, outside any
	// translation template.
	const p = { userName, previousEmail, newEmail };
	const safePrevious = escapeHtml(previousEmail);
	const safeNew = escapeHtml(newEmail);
	const subject = emailT(locale, 'email_changed_notif_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'email_changed_notif_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 16px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'email_changed_notif_body', p)}</p>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary"><strong>${safePrevious}</strong> → <strong>${safeNew}</strong></p>
		<p style="color:#4a5568;margin:0 0 16px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'email_changed_notif_action')}</p>
		${emailButton(supportUrl, emailT(locale, 'email_changed_notif_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'email_changed_notif_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'email_changed_notif_heading')}\n\n${emailT(locale, 'email_changed_notif_body', p, 'text')}\n\n${previousEmail} → ${newEmail}\n\n${emailT(locale, 'email_changed_notif_action')}\n${supportUrl}\n\n${emailT(locale, 'email_changed_notif_footer')}`;
	return { subject, html, text };
}

// ── Account Deletion Confirm ───────────────────────────────

/**
 * Renders the confirmation email sent to the user's CURRENT address when
 * they request an account deletion (closes F-03-006 — "Account-Loss-by-Click").
 *
 * Pre-fix `POST /api/users.delete` deleted on a single Cookie-authenticated
 * request; an attacker who could trigger a top-level form-submit (SameSite=Lax
 * does not block these from a phishing tab) could nuke a user's account in
 * one click. The user must now prove inbox control by following the link
 * in this email — same defense pattern as `email-change`, but with a 1 h
 * TTL because the operation is effectively irreversible.
 */
export function renderAccountDeletionConfirmEmail(
	opts: {
		userName: string;
		confirmUrl: string;
	} & EmailBranding
): EmailResult {
	const { userName, confirmUrl, locale, brandColor, logoUrl } = opts;
	const p = { userName };
	const subject = emailT(locale, 'account_deletion_subject');
	const body = `
		<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'account_deletion_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'account_deletion_body', p)}</p>
		${emailButton(confirmUrl, emailT(locale, 'account_deletion_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'account_deletion_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl, hidePreferences: true });
	const text = `${emailT(locale, 'account_deletion_heading')}\n\n${emailT(locale, 'account_deletion_body', p, 'text')}\n\n${confirmUrl}\n\n${emailT(locale, 'account_deletion_footer')}`;
	return { subject, html, text };
}

// ── Notification (generic) ──────────────────────────────────

/**
 * Renders a transactional notification email from a structured template
 * (F-14-006). The template flows in unchanged from `notify()` so the
 * mail body, the persisted bell-feed body and the web-push body all
 * derive from the same single source of truth.
 *
 * The HTML body uses `emailT('html')` which `escapeHtml()`s every
 * placeholder — so a hostile display name like `<img src=x onerror=…>`
 * arrives as `&lt;img …&gt;` and cannot break out of the `<p>` it lives
 * in. The subject + text body use `'text'` mode (no escaping, no tags).
 */
export function renderNotificationEmail(
	opts: {
		userName: string;
		template: NotifyTemplate;
		actionUrl?: string;
		actionLabel?: string;
	} & EmailBranding
): EmailResult {
	const { userName, template, actionUrl, locale, brandColor, logoUrl } = opts;
	const actionLabel = opts.actionLabel ?? emailT(locale, 'notification_cta');
	const textBody = renderNotifyTemplate(template, locale, 'text');
	const htmlBody = renderNotifyTemplate(template, locale, 'html');
	const subject = textBody.length > 60 ? textBody.slice(0, 57) + '…' : textBody;
	const btnHtml = actionUrl ? emailButton(actionUrl, actionLabel, brandColor) : '';
	const bodyHtml = `
		<h1 style="font-size:20px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">
			Hi ${escapeHtml(userName)},
		</h1>
		<p style="color:#4a5568;margin:0 0 24px;line-height:1.6;" class="email-text-secondary">${htmlBody}</p>
		${btnHtml}
		<p style="color:#9ca3af;font-size:12px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">
			${emailT(locale, 'notification_footer')}
		</p>
	`;
	const html = wrapEmailLayout(bodyHtml, {
		locale,
		brandColor,
		logoUrl,
		preferencesUrl: `${config.appUrl}/settings/notifications`,
	});
	const text = `${textBody}${actionUrl ? `\n\n${actionLabel}: ${actionUrl}` : ''}\n\n${emailT(locale, 'notification_manage')}: ${config.appUrl}/settings/notifications`;
	return { subject, html, text };
}

// ── Share ───────────────────────────────────────────────────

export function renderShareEmail(
	opts: {
		recipientName: string;
		sharerName: string;
		documentTitle: string;
		shareUrl: string;
	} & EmailBranding
): EmailResult {
	const { sharerName, documentTitle, shareUrl, locale, brandColor, logoUrl } = opts;
	const p = { sharerName, documentTitle };
	const subject = emailT(locale, 'share_subject', p, 'text');
	const body = `
		<h1 style="font-size:20px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'share_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'share_body', p)}</p>
		${emailButton(shareUrl, emailT(locale, 'share_cta'), brandColor)}
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl });
	const text = `${emailT(locale, 'share_body', p, 'text')}\n\n${shareUrl}`;
	return { subject, html, text };
}

// ── Comment ─────────────────────────────────────────────────

export function renderCommentEmail(
	opts: {
		recipientName: string;
		commenterName: string;
		documentTitle: string;
		commentSnippet: string;
		documentUrl: string;
	} & EmailBranding
): EmailResult {
	const {
		commenterName,
		documentTitle,
		commentSnippet,
		documentUrl,
		locale,
		brandColor,
		logoUrl,
	} = opts;
	const p = { commenterName, documentTitle };
	const subject = emailT(locale, 'comment_subject', p, 'text');
	const snippet =
		commentSnippet.length > 200 ? commentSnippet.slice(0, 200) + '…' : commentSnippet;
	const body = `
		<h1 style="font-size:20px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'comment_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 12px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'comment_body', p)}</p>
		<blockquote style="border-left:3px solid #d1d5db;padding-left:12px;margin:12px 0 24px;color:#6b7280;font-style:italic;line-height:1.5;">
			${escapeHtml(snippet)}
		</blockquote>
		${emailButton(documentUrl, emailT(locale, 'comment_cta'), brandColor)}
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl });
	const text = `${emailT(locale, 'comment_body', p, 'text')}\n\n"${snippet}"\n\n${documentUrl}`;
	return { subject, html, text };
}

// ── Mention ─────────────────────────────────────────────────

export function renderMentionEmail(
	opts: {
		recipientName: string;
		mentionerName: string;
		documentTitle: string;
		documentUrl: string;
	} & EmailBranding
): EmailResult {
	const { mentionerName, documentTitle, documentUrl, locale, brandColor, logoUrl } = opts;
	const p = { mentionerName, documentTitle };
	const subject = emailT(locale, 'mention_subject', p, 'text');
	const body = `
		<h1 style="font-size:20px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'mention_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'mention_body', p)}</p>
		${emailButton(documentUrl, emailT(locale, 'mention_cta'), brandColor)}
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl });
	const text = `${emailT(locale, 'mention_body', p, 'text')}\n\n${documentUrl}`;
	return { subject, html, text };
}

// ── Export Ready ────────────────────────────────────────────

export function renderExportReadyEmail(
	opts: {
		recipientName: string;
		exportUrl: string;
		collectionName: string;
	} & EmailBranding
): EmailResult {
	const { collectionName, exportUrl, locale, brandColor, logoUrl } = opts;
	const p = { collectionName };
	const subject = emailT(locale, 'export_subject', p, 'text');
	const body = `
		<h1 style="font-size:20px;font-weight:600;margin:0 0 8px;color:#1a202c;" class="email-text">${emailT(locale, 'export_heading')}</h1>
		<p style="color:#4a5568;margin:0 0 28px;line-height:1.6;" class="email-text-secondary">${emailT(locale, 'export_body', p)}</p>
		${emailButton(exportUrl, emailT(locale, 'export_cta'), brandColor)}
		<p style="color:#9ca3af;font-size:13px;margin:28px 0 0;line-height:1.5;" class="email-text-muted">${emailT(locale, 'export_footer')}</p>
	`;
	const html = wrapEmailLayout(body, { locale, brandColor, logoUrl });
	const text = `${emailT(locale, 'export_body', p, 'text')}\n\n${exportUrl}\n\n${emailT(locale, 'export_footer')}`;
	return { subject, html, text };
}
