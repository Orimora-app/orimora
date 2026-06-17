import { emailT } from './translations';
import { config } from '../config';

export interface EmailLayoutOptions {
	brandColor?: string | null;
	logoUrl?: string | null;
	appName?: string;
	locale: string;
	/** Override the preferences URL (defaults to /settings/notifications). */
	preferencesUrl?: string;
	/** Hide the "Manage preferences" footer link (e.g. for login/invite mails). */
	hidePreferences?: boolean;
}

const DEFAULT_BRAND = '#3b82f6';

function esc(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * Generates an inline-CSS button for email clients.
 * Using `<a>` with padding+background — bulletproof across Outlook/Gmail/Apple Mail.
 */
export function emailButton(href: string, label: string, brandColor?: string | null): string {
	const bg = esc(brandColor ?? DEFAULT_BRAND);
	return `<a href="${esc(href)}" target="_blank" style="display:inline-block;background:${bg};color:#ffffff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:600;font-size:15px;line-height:1.4;mso-padding-alt:0;text-align:center;">
	<!--[if mso]><i style="letter-spacing:28px;mso-font-width:-100%;mso-text-raise:18pt">&nbsp;</i><![endif]-->
	<span style="mso-text-raise:9pt;">${esc(label)}</span>
	<!--[if mso]><i style="letter-spacing:28px;mso-font-width:-100%">&nbsp;</i><![endif]-->
</a>`;
}

function logoHtml(logoUrl: string | null | undefined, appName: string): string {
	if (logoUrl) {
		return `<img src="${esc(logoUrl)}" alt="${esc(appName)}" width="32" height="32" style="width:32px;height:32px;border-radius:6px;object-fit:contain;vertical-align:middle;" />`;
	}
	return `<span style="display:inline-block;width:32px;height:32px;border-radius:6px;background:${DEFAULT_BRAND};vertical-align:middle;text-align:center;line-height:32px;color:#fff;font-weight:700;font-size:16px;">${esc(appName.charAt(0))}</span>`;
}

/**
 * Wraps email body content in a consistent branded HTML layout.
 * Table-based for maximum email client compatibility.
 */
export function wrapEmailLayout(body: string, opts: EmailLayoutOptions): string {
	const brand = opts.brandColor ?? DEFAULT_BRAND;
	const appName = opts.appName ?? 'Orimora';
	const locale = opts.locale;
	const baseUrl = config.appUrl.replace(/\/$/, '');
	const prefsUrl = opts.preferencesUrl ?? `${baseUrl}/settings/notifications`;

	const preferencesLink = opts.hidePreferences
		? ''
		: `<a href="${esc(prefsUrl)}" style="color:#9ca3af;text-decoration:underline;text-underline-offset:2px;">${esc(emailT(locale, 'layout_preferences'))}</a>`;

	const footerDivider = opts.hidePreferences
		? ''
		: `<span style="color:#d1d5db;margin:0 6px;">·</span>`;

	return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="${esc(locale)}">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<title>${esc(appName)}</title>
<!--[if !mso]><!-->
<style type="text/css">
@media (prefers-color-scheme: dark) {
	.email-bg { background-color: #1a1a2e !important; }
	.email-card { background-color: #16213e !important; }
	.email-text { color: #e2e8f0 !important; }
	.email-text-secondary { color: #a0aec0 !important; }
	.email-text-muted { color: #718096 !important; }
	.email-border { border-color: #2d3748 !important; }
}
</style>
<!--<![endif]-->
</head>
<body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-bg" style="background-color:#f4f5f7;">
<tr><td align="center" style="padding:32px 16px 16px;">

<!-- Header -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td align="center" style="padding-bottom:24px;">
	<a href="${esc(baseUrl)}" style="text-decoration:none;color:inherit;">
		${logoHtml(opts.logoUrl, appName)}
		<span style="display:inline-block;vertical-align:middle;margin-left:8px;font-size:17px;font-weight:700;color:#1a202c;" class="email-text">${esc(appName)}</span>
	</a>
</td></tr>
</table>

<!-- Card -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td class="email-card" style="background:#ffffff;border-radius:12px;padding:36px 32px 32px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
${body}
</td></tr>
</table>

<!-- Footer -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td align="center" style="padding:20px 16px 32px;">
	<p class="email-text-muted" style="margin:0;font-size:12px;line-height:1.5;color:#9ca3af;">
		${preferencesLink}${footerDivider}<span>${esc(emailT(locale, 'layout_powered_by'))}</span>
	</p>
</td></tr>
</table>

</td></tr>
</table>
<!-- Brand accent line -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td style="height:3px;background:${esc(brand)};font-size:1px;line-height:1px;">&nbsp;</td></tr>
</table>
</body>
</html>`;
}
