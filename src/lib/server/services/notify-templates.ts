/**
 * F-14-006 — Structured notification templates.
 *
 * Before this refactor `notify(db, { body: '<some HTML string>' })` accepted
 * an arbitrary pre-formatted string and embedded it raw into the mail body
 * (`<p>${notifBody}</p>`). The contract was "callers must build a safe
 * HTML string"; nothing in the type system or the runtime enforced that.
 * If a future caller ever passed unescaped user input as `body`, the mail
 * renderer would happily inject it as HTML — the same class of XSS that
 * F-14-001 closed for the `emailT()`-templated mails.
 *
 * The new contract is type-driven: callers hand `notify()` a structured
 * `NotifyTemplate` — a discriminated union over every event type the
 * notification pipeline knows about — and never see the rendered string
 * at all. `renderNotifyTemplate()` resolves the template to a localised
 * body via the same `emailT()` chokepoint that the transactional mails
 * use, so HTML-mode automatically `escapeHtml()`s every placeholder and
 * text-mode strips template tags cleanly.
 *
 * Storage:
 *   - `notifications.body` keeps the recipient-locale, text-mode render
 *     (current behaviour: the bell-feed UI reads `body` straight from
 *     the DB row, no per-render localisation step).
 *   - `renderNotificationEmail()` re-renders in `'html'` mode from the
 *     template so the bold-name visual emphasis remains for mail clients.
 *   - Web-push reuses the text-mode body that already sits in the DB row
 *     (push has no HTML rendering surface).
 *
 * Adding a new event:
 *   1. Add a discriminator to `NotifyTemplate`.
 *   2. Add a `notif_tpl_<type>` key to `en` + `de` in `translations.ts`.
 *   3. Map the discriminator to the key + params in `renderNotifyTemplate`.
 *   4. Add a render test in `notify-templates.test.ts`.
 *
 * `notif_tpl_*` keys are intentionally separate from the existing
 * `notification_*` keys (which only carry CTA/footer/manage strings for
 * the generic mail layout) so a future templating change to one set does
 * not silently affect the other.
 */
import { emailT, type EmailTMode } from '#lib/server/email/translations.ts';

/**
 * Every notification event the pipeline can fan out.
 *
 * `type` is the route discriminator. The named fields are required for
 * the matching `notif_tpl_<type>` translation template — adding a new
 * field here without adding the corresponding placeholder to all
 * locales will produce a literal `{newField}` in the rendered string.
 */
export type NotifyTemplate =
	| { type: 'mention'; actorLabel: string; documentTitle: string }
	| { type: 'comment_reply'; actorLabel: string; documentTitle: string }
	| { type: 'comment_new'; actorLabel: string; documentTitle: string }
	| { type: 'document_updated'; actorLabel: string; documentTitle: string }
	| { type: 'document_published'; actorLabel: string; documentTitle: string }
	| { type: 'collection_updated'; actorLabel: string; collectionName: string }
	| {
			type: 'collection_archived';
			actorLabel: string;
			collectionName: string;
			archived: boolean;
	  }
	| { type: 'invite_accepted'; actorLabel: string }
	| { type: 'member_joined'; actorLabel: string; teamName: string }
	| { type: 'badge_earned'; emoji: string; badgeName: string }
	| { type: 'level_up'; level: number }
	| { type: 'streak_milestone'; days: number };

/**
 * Resolves a `NotifyTemplate` to a localised body string.
 *
 * `'text'` mode is what gets persisted to `notifications.body` and what
 * web-push sends. `'html'` mode is what `renderNotificationEmail()`
 * embeds into the mail layout — placeholders are HTML-escaped, so a
 * hostile display name like `<img src=x onerror=…>` arrives as
 * `&lt;img …&gt;` and cannot break out of the `<p>` it lives in.
 */
export function renderNotifyTemplate(
	tpl: NotifyTemplate,
	locale: string,
	mode: EmailTMode
): string {
	switch (tpl.type) {
		case 'mention':
			return emailT(
				locale,
				'notif_tpl_mention',
				{ actorLabel: tpl.actorLabel, documentTitle: tpl.documentTitle },
				mode
			);
		case 'comment_reply':
			return emailT(
				locale,
				'notif_tpl_comment_reply',
				{ actorLabel: tpl.actorLabel, documentTitle: tpl.documentTitle },
				mode
			);
		case 'comment_new':
			return emailT(
				locale,
				'notif_tpl_comment_new',
				{ actorLabel: tpl.actorLabel, documentTitle: tpl.documentTitle },
				mode
			);
		case 'document_updated':
			return emailT(
				locale,
				'notif_tpl_document_updated',
				{ actorLabel: tpl.actorLabel, documentTitle: tpl.documentTitle },
				mode
			);
		case 'document_published':
			return emailT(
				locale,
				'notif_tpl_document_published',
				{ actorLabel: tpl.actorLabel, documentTitle: tpl.documentTitle },
				mode
			);
		case 'collection_updated':
			return emailT(
				locale,
				'notif_tpl_collection_updated',
				{ actorLabel: tpl.actorLabel, collectionName: tpl.collectionName },
				mode
			);
		case 'collection_archived':
			return emailT(
				locale,
				tpl.archived ? 'notif_tpl_collection_archived' : 'notif_tpl_collection_restored',
				{ actorLabel: tpl.actorLabel, collectionName: tpl.collectionName },
				mode
			);
		case 'invite_accepted':
			return emailT(
				locale,
				'notif_tpl_invite_accepted',
				{ actorLabel: tpl.actorLabel },
				mode
			);
		case 'member_joined':
			return emailT(
				locale,
				'notif_tpl_member_joined',
				{ actorLabel: tpl.actorLabel, teamName: tpl.teamName },
				mode
			);
		case 'badge_earned':
			return emailT(
				locale,
				'notif_tpl_badge_earned',
				{ emoji: tpl.emoji, badgeName: tpl.badgeName },
				mode
			);
		case 'level_up':
			return emailT(locale, 'notif_tpl_level_up', { level: String(tpl.level) }, mode);
		case 'streak_milestone':
			return emailT(locale, 'notif_tpl_streak_milestone', { days: String(tpl.days) }, mode);
	}
}

/**
 * Maps the template discriminator to the persisted `notification_type`
 * enum value. Several distinct templates (`collection_archived` vs.
 * `collection_restored`) collapse to the same DB enum (`collection_updated`)
 * because the enum is intentionally coarser than the UI copy.
 */
export function notificationTypeFor(
	tpl: NotifyTemplate
):
	| 'document_updated'
	| 'document_published'
	| 'document_mentioned'
	| 'collection_updated'
	| 'invite_accepted'
	| 'member_joined'
	| 'comment_new'
	| 'comment_reply'
	| 'badge_earned'
	| 'level_up'
	| 'streak_milestone' {
	switch (tpl.type) {
		case 'mention':
			return 'document_mentioned';
		case 'comment_reply':
			return 'comment_reply';
		case 'comment_new':
			return 'comment_new';
		case 'document_updated':
			return 'document_updated';
		case 'document_published':
			return 'document_published';
		case 'collection_updated':
		case 'collection_archived':
			return 'collection_updated';
		case 'invite_accepted':
			return 'invite_accepted';
		case 'member_joined':
			return 'member_joined';
		case 'badge_earned':
			return 'badge_earned';
		case 'level_up':
			return 'level_up';
		case 'streak_milestone':
			return 'streak_milestone';
	}
}
