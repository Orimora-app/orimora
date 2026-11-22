export type EmailLocale = 'en' | 'de';

const en = {
	// Magic Link
	magic_link_subject: 'Your sign-in link',
	magic_link_heading: 'Sign in to Orimora',
	magic_link_body:
		'Click the button below to sign in. This link expires in 1 hour and can only be used once.',
	magic_link_cta: 'Sign in',
	magic_link_footer: "If you didn't request this, you can safely ignore this email.",

	// Welcome
	welcome_subject: 'Welcome to {teamName} on Orimora',
	welcome_heading: 'Your workspace is ready',
	welcome_body:
		"Hi {userName}, you've created <strong>{teamName}</strong>. You can start writing documents, invite teammates from Settings → Members, and explore collections from the sidebar.",
	welcome_cta: 'Open Orimora',
	welcome_footer: "If you didn't create this workspace, contact your administrator.",

	// Invite
	invite_subject: '{inviterName} invited you to {teamName}',
	invite_heading: "You're invited!",
	invite_body:
		'<strong>{inviterName}</strong> has invited you to join <strong>{teamName}</strong> on Orimora.',
	invite_cta: 'Accept invitation',
	invite_no_password:
		'No password needed: the link signs you in directly. Later you sign in with just your email address.',
	invite_footer:
		"This invitation expires in 7 days. If you didn't expect this email, you can safely ignore it.",

	// Invite Reminder
	invite_reminder_subject: 'Reminder: Join {teamName} on Orimora',
	invite_reminder_heading: 'Still interested?',
	invite_reminder_body:
		'<strong>{inviterName}</strong> invited you to join <strong>{teamName}</strong> on Orimora. This is a friendly reminder — the invitation is still open.',
	invite_reminder_cta: 'Accept invitation',
	invite_reminder_footer: "If you didn't expect this email, you can ignore it.",

	// Email Change — verification (sent to the NEW address)
	email_change_subject: 'Confirm your new email address',
	email_change_heading: 'Confirm email change',
	email_change_body:
		'Hi {userName}, you requested to use this address for your Orimora account. Confirm below to verify it. For your security, the change also has to be authorised from your current email address — it only takes effect once both are confirmed.',
	email_change_cta: 'Confirm new email address',
	email_change_footer:
		"This link expires in 24 hours. If you didn't request this, you can safely ignore this email.",

	// Email Change — authorisation (sent to the OLD/current address)
	email_change_authorize_subject: 'Authorise the email change on your Orimora account',
	email_change_authorize_heading: 'Authorise email change',
	email_change_authorize_body:
		'Hi {userName}, a request was made to change the email address on your Orimora account to <strong>{newEmail}</strong>. For your security this change needs your approval from this address. If this was you, authorise it below — the change only takes effect once the new address is also confirmed.',
	email_change_authorize_cta: 'Authorise change',
	email_change_authorize_reject: "This wasn't you? Reject this change.",
	email_change_authorize_footer:
		"This link expires in 24 hours. If you didn't request this, reject it above — without approval from both addresses the change cannot complete.",

	// Email Changed (notification to PREVIOUS address — security signal)
	email_changed_notif_subject: 'Security alert: your Orimora email was changed',
	email_changed_notif_heading: 'Your email address was changed',
	email_changed_notif_body:
		'Hi {userName}, the email address on your Orimora account was just changed.',
	email_changed_notif_action:
		'If you did NOT make this change, your account may have been compromised. Please contact support immediately — they can revert the change and secure your account.',
	email_changed_notif_cta: 'Contact support',
	email_changed_notif_footer:
		"This is an automated security notification sent to your previous email address. You're receiving it because you can no longer sign in to this account at the previous address.",

	// Second factor reset by an admin (notification to the affected account)
	mfa_reset_notif_subject: 'Security notice: your second factor was reset',
	mfa_reset_notif_heading: 'Your second factor was reset',
	mfa_reset_notif_body:
		'Hi {userName}, an admin of your workspace removed the authenticator app and the backup codes from your Orimora account, so that you can sign in again with your sign-in link alone.',
	mfa_reset_notif_action:
		'If you asked for this, sign in and set up a new second factor in the security settings. If you did NOT ask for it, tell an admin of your workspace right away: someone may be trying to get into your account.',
	mfa_reset_notif_cta: 'Open security settings',
	mfa_reset_notif_footer:
		'This is an automated security notification. Passkeys on your account were not removed.',

	// Account Deletion Confirm
	account_deletion_subject: 'Confirm account deletion',
	account_deletion_heading: 'Confirm account deletion',
	account_deletion_body:
		'Hi {userName}, you requested to delete your Orimora account. This action will anonymise your profile, sign you out everywhere, and prevent further sign-ins. Click the button below to confirm — the link expires in 1 hour.',
	account_deletion_cta: 'Confirm account deletion',
	account_deletion_footer:
		"If you didn't request this, your account is still safe — simply ignore this email and the link will expire.",

	// Notification (generic)
	notification_cta: 'View',
	notification_footer: "You're receiving this because you have email notifications enabled.",
	notification_manage: 'Manage preferences',

	// Notification template bodies (F-14-006 — structured, safe-by-default)
	// These render the bell-feed body, the email body, and the web-push
	// body for events fanned out via `notify()`. All placeholders are
	// HTML-escaped by `emailT('html')` and pass through raw in `'text'`.
	// In-app feed stores the `'text'` mode in `notifications.body`.
	notif_tpl_mention: '{actorLabel} mentioned you in "{documentTitle}".',
	notif_tpl_comment_reply: '{actorLabel} replied to your comment on "{documentTitle}".',
	notif_tpl_comment_new: '{actorLabel} commented on "{documentTitle}".',
	notif_tpl_document_updated: '{actorLabel} updated "{documentTitle}".',
	notif_tpl_document_published: '{actorLabel} published "{documentTitle}".',
	notif_tpl_collection_updated: '{actorLabel} updated collection "{collectionName}".',
	notif_tpl_collection_archived: '{actorLabel} archived collection "{collectionName}".',
	notif_tpl_collection_restored: '{actorLabel} restored collection "{collectionName}".',
	notif_tpl_invite_accepted: '{actorLabel} accepted your invitation and joined the team.',
	notif_tpl_member_joined: '{actorLabel} joined "{teamName}".',
	notif_tpl_badge_earned: '{emoji} You earned the "{badgeName}" badge!',
	notif_tpl_level_up: 'Level up! You reached level {level}.',
	notif_tpl_streak_milestone: '{days}-day streak unlocked. Keep it going!',

	// Share
	share_subject: '{sharerName} shared "{documentTitle}" with you',
	share_heading: 'A document was shared with you',
	share_body:
		'<strong>{sharerName}</strong> shared the document <strong>"{documentTitle}"</strong> with you.',
	share_cta: 'Open Document',

	// Comment
	comment_subject: '{commenterName} commented on "{documentTitle}"',
	comment_heading: 'New comment',
	comment_body:
		'<strong>{commenterName}</strong> left a comment on <strong>"{documentTitle}"</strong>:',
	comment_cta: 'View Comment',

	// Mention
	mention_subject: '{mentionerName} mentioned you in "{documentTitle}"',
	mention_heading: 'You were mentioned',
	mention_body:
		'<strong>{mentionerName}</strong> mentioned you in <strong>"{documentTitle}"</strong>.',
	mention_cta: 'View Document',

	// Export
	export_subject: 'Your export of "{collectionName}" is ready',
	export_heading: 'Export ready',
	export_body: 'Your export of <strong>"{collectionName}"</strong> is ready for download.',
	export_cta: 'Download Export',
	export_footer: 'This download link expires in 24 hours.',

	// Layout
	layout_preferences: 'Manage preferences',
	layout_powered_by: 'Powered by Orimora',
} as const;

const de: Record<keyof typeof en, string> = {
	// Magic Link
	magic_link_subject: 'Dein Anmelde-Link',
	magic_link_heading: 'Bei Orimora anmelden',
	magic_link_body:
		'Klicke auf den Button, um dich anzumelden. Der Link ist 1 Stunde gültig und kann nur einmal verwendet werden.',
	magic_link_cta: 'Anmelden',
	magic_link_footer: 'Falls du das nicht angefordert hast, kannst du diese E-Mail ignorieren.',

	// Welcome
	welcome_subject: 'Willkommen bei {teamName} auf Orimora',
	welcome_heading: 'Dein Workspace ist bereit',
	welcome_body:
		'Hallo {userName}, du hast <strong>{teamName}</strong> erstellt. Du kannst jetzt Dokumente schreiben, Teammitglieder unter Einstellungen → Mitglieder einladen und Sammlungen in der Seitenleiste erkunden.',
	welcome_cta: 'Orimora öffnen',
	welcome_footer:
		'Falls du diesen Workspace nicht erstellt hast, kontaktiere deinen Administrator.',

	// Invite
	invite_subject: '{inviterName} hat dich zu {teamName} eingeladen',
	invite_heading: 'Du bist eingeladen!',
	invite_body:
		'<strong>{inviterName}</strong> hat dich eingeladen, <strong>{teamName}</strong> auf Orimora beizutreten.',
	invite_cta: 'Einladung annehmen',
	invite_no_password:
		'Kein Passwort nötig: Der Link meldet dich direkt an. Später meldest du dich einfach mit deiner E-Mail-Adresse an.',
	invite_footer:
		'Diese Einladung läuft in 7 Tagen ab. Falls du diese E-Mail nicht erwartet hast, kannst du sie ignorieren.',

	// Invite Reminder
	invite_reminder_subject: 'Erinnerung: Tritt {teamName} auf Orimora bei',
	invite_reminder_heading: 'Noch interessiert?',
	invite_reminder_body:
		'<strong>{inviterName}</strong> hat dich eingeladen, <strong>{teamName}</strong> auf Orimora beizutreten. Dies ist eine freundliche Erinnerung — die Einladung ist noch offen.',
	invite_reminder_cta: 'Einladung annehmen',
	invite_reminder_footer: 'Falls du diese E-Mail nicht erwartet hast, kannst du sie ignorieren.',

	// Email Change — Verifizierung (an die NEUE Adresse)
	email_change_subject: 'Bestätige deine neue E-Mail-Adresse',
	email_change_heading: 'E-Mail-Änderung bestätigen',
	email_change_body:
		'Hallo {userName}, du möchtest diese Adresse für dein Orimora-Konto verwenden. Bestätige sie unten. Zu deiner Sicherheit muss die Änderung zusätzlich von deiner aktuellen E-Mail-Adresse autorisiert werden — sie wird erst wirksam, wenn beide bestätigt sind.',
	email_change_cta: 'Neue E-Mail bestätigen',
	email_change_footer:
		'Dieser Link ist 24 Stunden gültig. Falls du das nicht angefordert hast, kannst du diese E-Mail ignorieren.',

	// Email Change — Autorisierung (an die ALTE/aktuelle Adresse)
	email_change_authorize_subject: 'Autorisiere die E-Mail-Änderung deines Orimora-Kontos',
	email_change_authorize_heading: 'E-Mail-Änderung autorisieren',
	email_change_authorize_body:
		'Hallo {userName}, es wurde angefordert, die E-Mail-Adresse deines Orimora-Kontos auf <strong>{newEmail}</strong> zu ändern. Zu deiner Sicherheit muss diese Änderung von dieser Adresse freigegeben werden. Wenn du das warst, autorisiere sie unten — die Änderung wird erst wirksam, wenn auch die neue Adresse bestätigt ist.',
	email_change_authorize_cta: 'Änderung autorisieren',
	email_change_authorize_reject: 'Warst du das nicht? Änderung ablehnen.',
	email_change_authorize_footer:
		'Dieser Link ist 24 Stunden gültig. Falls du das nicht angefordert hast, lehne die Änderung oben ab — ohne Freigabe beider Adressen kann sie nicht abgeschlossen werden.',

	// Email Changed (Benachrichtigung an die ALTE Adresse — Sicherheitssignal)
	email_changed_notif_subject: 'Sicherheitswarnung: Deine Orimora-E-Mail wurde geändert',
	email_changed_notif_heading: 'Deine E-Mail-Adresse wurde geändert',
	email_changed_notif_body:
		'Hallo {userName}, die E-Mail-Adresse deines Orimora-Kontos wurde gerade geändert.',
	email_changed_notif_action:
		'Falls du diese Änderung NICHT vorgenommen hast, könnte dein Konto kompromittiert sein. Bitte kontaktiere sofort den Support — er kann die Änderung rückgängig machen und dein Konto absichern.',
	email_changed_notif_cta: 'Support kontaktieren',
	email_changed_notif_footer:
		'Dies ist eine automatische Sicherheitsbenachrichtigung an deine vorherige E-Mail-Adresse. Du erhältst sie, weil du dich an dieser Adresse nicht mehr in dieses Konto einloggen kannst.',

	// Zweiter Faktor durch einen Admin zurückgesetzt (Benachrichtigung an das betroffene Konto)
	mfa_reset_notif_subject: 'Sicherheitshinweis: Dein zweiter Faktor wurde zurückgesetzt',
	mfa_reset_notif_heading: 'Dein zweiter Faktor wurde zurückgesetzt',
	mfa_reset_notif_body:
		'Hallo {userName}, ein Admin deines Workspace hat die Authenticator-App und die Backup-Codes aus deinem Orimora-Konto entfernt, damit du dich wieder allein mit dem Anmeldelink anmelden kannst.',
	mfa_reset_notif_action:
		'Wenn du darum gebeten hast, melde dich an und richte in den Sicherheitseinstellungen einen neuen zweiten Faktor ein. Wenn du NICHT darum gebeten hast, sag sofort einem Admin deines Workspace Bescheid: Möglicherweise versucht jemand, in dein Konto zu gelangen.',
	mfa_reset_notif_cta: 'Sicherheitseinstellungen öffnen',
	mfa_reset_notif_footer:
		'Dies ist eine automatische Sicherheitsbenachrichtigung. Passkeys in deinem Konto wurden nicht entfernt.',

	// Account Deletion Confirm
	account_deletion_subject: 'Kontolöschung bestätigen',
	account_deletion_heading: 'Kontolöschung bestätigen',
	account_deletion_body:
		'Hallo {userName}, du hast die Löschung deines Orimora-Kontos angefordert. Diese Aktion anonymisiert dein Profil, meldet dich überall ab und verhindert weitere Anmeldungen. Klicke auf den Button unten zum Bestätigen — der Link ist 1 Stunde gültig.',
	account_deletion_cta: 'Kontolöschung bestätigen',
	account_deletion_footer:
		'Falls du das nicht angefordert hast, ist dein Konto weiterhin sicher — ignoriere diese E-Mail einfach und der Link verfällt.',

	// Notification (generic)
	notification_cta: 'Ansehen',
	notification_footer:
		'Du erhältst diese E-Mail, weil du E-Mail-Benachrichtigungen aktiviert hast.',
	notification_manage: 'Einstellungen verwalten',

	// Notification template bodies (F-14-006)
	notif_tpl_mention: '{actorLabel} hat dich in „{documentTitle}" erwähnt.',
	notif_tpl_comment_reply:
		'{actorLabel} hat auf deinen Kommentar zu „{documentTitle}" geantwortet.',
	notif_tpl_comment_new: '{actorLabel} hat „{documentTitle}" kommentiert.',
	notif_tpl_document_updated: '{actorLabel} hat „{documentTitle}" aktualisiert.',
	notif_tpl_document_published: '{actorLabel} hat „{documentTitle}" veröffentlicht.',
	notif_tpl_collection_updated: '{actorLabel} hat die Sammlung „{collectionName}" aktualisiert.',
	notif_tpl_collection_archived: '{actorLabel} hat die Sammlung „{collectionName}" archiviert.',
	notif_tpl_collection_restored:
		'{actorLabel} hat die Sammlung „{collectionName}" wiederhergestellt.',
	notif_tpl_invite_accepted:
		'{actorLabel} hat deine Einladung angenommen und ist dem Team beigetreten.',
	notif_tpl_member_joined: '{actorLabel} ist „{teamName}" beigetreten.',
	notif_tpl_badge_earned: '{emoji} Du hast das Abzeichen „{badgeName}" erhalten!',
	notif_tpl_level_up: 'Level up! Du hast Level {level} erreicht.',
	notif_tpl_streak_milestone: '{days}-Tage-Streak erreicht. Mach weiter so!',

	// Share
	share_subject: '{sharerName} hat „{documentTitle}" mit dir geteilt',
	share_heading: 'Ein Dokument wurde mit dir geteilt',
	share_body:
		'<strong>{sharerName}</strong> hat das Dokument <strong>„{documentTitle}"</strong> mit dir geteilt.',
	share_cta: 'Dokument öffnen',

	// Comment
	comment_subject: '{commenterName} hat „{documentTitle}" kommentiert',
	comment_heading: 'Neuer Kommentar',
	comment_body:
		'<strong>{commenterName}</strong> hat einen Kommentar zu <strong>„{documentTitle}"</strong> hinterlassen:',
	comment_cta: 'Kommentar ansehen',

	// Mention
	mention_subject: '{mentionerName} hat dich in „{documentTitle}" erwähnt',
	mention_heading: 'Du wurdest erwähnt',
	mention_body:
		'<strong>{mentionerName}</strong> hat dich in <strong>„{documentTitle}"</strong> erwähnt.',
	mention_cta: 'Dokument ansehen',

	// Export
	export_subject: 'Dein Export von „{collectionName}" ist bereit',
	export_heading: 'Export bereit',
	export_body: 'Dein Export von <strong>„{collectionName}"</strong> steht zum Download bereit.',
	export_cta: 'Export herunterladen',
	export_footer: 'Dieser Download-Link ist 24 Stunden gültig.',

	// Layout
	layout_preferences: 'Einstellungen verwalten',
	layout_powered_by: 'Betrieben mit Orimora',
};

type TranslationKey = keyof typeof en;

const locales: Record<EmailLocale, Record<string, string>> = { en, de };

/**
 * Render mode for {@link emailT}.
 *
 *  - `'html'` (default, **safe by default**): HTML-escapes every
 *    placeholder value before injecting it into the template, so
 *    untrusted strings like `<img src=x onerror=...>` arrive as
 *    `&lt;img …&gt;` and cannot inject markup. Static `<strong>`/`<em>`
 *    tags in the template itself are author-controlled and pass through
 *    untouched.
 *  - `'text'`: emits a plain-text version — placeholder values pass
 *    through **unescaped** (a text body shows literal `&` instead of
 *    `&amp;`), and any HTML tags that exist in the static template are
 *    stripped. Use this for plain-text fallback bodies AND for subject
 *    lines (mail subjects are never rendered as HTML, so escaping would
 *    make `&amp;` clutter the inbox view).
 */
export type EmailTMode = 'html' | 'text';

/**
 * Escapes the five HTML special characters needed to make a string safe
 * inside both text contexts and attribute contexts.
 *
 * Closes F-14-001 (Mail-HTML-Injection / Mail-XSS): a username, team
 * name, document title etc. fed straight into a translation placeholder
 * could previously emit `<img src=x onerror=…>` inside `<strong>{…}</strong>`,
 * leaving the rendered mail HTML wide open. Several render functions
 * partially mitigated this with ad-hoc `.replace(/</g, '&lt;')` calls,
 * but the coverage was inconsistent — moving the policy into `emailT`
 * gives us one chokepoint that is safe by default.
 *
 * Exported so render functions in `index.ts` can also escape values they
 * embed directly into the HTML body (e.g. a comment snippet that is not
 * routed through a translation placeholder).
 */
export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/**
 * Resolves a translation key for the given locale.
 * Supports `{param}` placeholders replaced from `params`.
 * Falls back to English for unknown locales or missing keys.
 *
 * @param mode — `'html'` (default, safe-by-default) HTML-escapes params;
 *               `'text'` strips tags from the template and leaves params raw.
 *               See {@link EmailTMode} for the full rationale.
 */
export function emailT(
	locale: string,
	key: TranslationKey,
	params?: Record<string, string>,
	mode: EmailTMode = 'html'
): string {
	const lang = locales[locale as EmailLocale] ?? locales.en;
	let text = lang[key] ?? locales.en[key] ?? key;
	if (params) {
		for (const [k, v] of Object.entries(params)) {
			const safeValue = mode === 'html' ? escapeHtml(v) : v;
			text = text.replaceAll(`{${k}}`, safeValue);
		}
	}
	if (mode === 'text') {
		// Strip any HTML tags that the static template carries for the HTML
		// path. Templates use `<strong>{name}</strong>` for visual emphasis;
		// a plain-text recipient should not see the raw tags.
		text = text.replace(/<[^>]*>/g, '');
	}
	return text;
}
