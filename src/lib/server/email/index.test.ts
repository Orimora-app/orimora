import { describe, it, expect } from 'vitest';
import {
	renderInviteEmail,
	renderInviteReminderEmail,
	renderMentionEmail,
	renderCommentEmail,
	renderShareEmail,
	renderWelcomeEmail,
	renderEmailChangeEmail,
	renderEmailChangedNotificationEmail,
	renderAccountDeletionConfirmEmail,
	renderNotificationEmail,
	renderExportReadyEmail,
} from './index';

/**
 * F-14-001 — Integration regression: end-to-end render functions must not
 * emit injectable HTML when fed hostile placeholder values.
 *
 * Where `translations.test.ts` pins the contract of `emailT()` itself,
 * this file pins the contract of the public `renderXxxEmail()` API — the
 * full pipeline that produces the bytes we hand to nodemailer. We focus
 * on the cross-user vectors first (invite, mention, comment, share —
 * attacker controls a string the victim sees) and then the self-targeted
 * flows (welcome, account-deletion, …) for completeness.
 */
const XSS_HTML = '<img src=x onerror=alert(1)>';
const XSS_SCRIPT = '<script>alert("pwn")</script>';
const XSS_BREAKOUT = '"><script>alert(1)</script><span class="';

/**
 * Asserts no opening tag for the well-known XSS vector elements exists.
 *
 * We deliberately only check the **tag start** (`<img`, `<script`, …), not
 * attribute substrings like `onerror=` — once a tag is properly escaped
 * (`&lt;img src=x onerror=…&gt;`) the `onerror=` substring survives as
 * inert text content, which is completely safe.
 */
function expectNoExecutableHtml(html: string): void {
	const lower = html.toLowerCase();
	expect(lower).not.toContain('<img');
	expect(lower).not.toContain('<script');
	expect(lower).not.toContain('<iframe');
	expect(lower).not.toContain('<svg');
	expect(lower).not.toContain('<object');
	expect(lower).not.toContain('<embed');
}

describe('renderInviteEmail — cross-user XSS surface', () => {
	it('escapes a malicious inviterName', () => {
		const { html, subject } = renderInviteEmail({
			inviterName: XSS_HTML,
			teamName: 'Acme',
			inviteUrl: 'https://example.com/invite/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
		// Subject is text — no HTML injection possible there either
		expect(subject).not.toContain('<img');
		expect(subject).toContain('Acme');
	});

	it('escapes a malicious teamName', () => {
		const { html } = renderInviteEmail({
			inviterName: 'Alice',
			teamName: XSS_SCRIPT,
			inviteUrl: 'https://example.com/invite/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});

	it('preserves benign content (e.g. ampersand in name)', () => {
		const { html } = renderInviteEmail({
			inviterName: 'A & B',
			teamName: 'X & Y',
			inviteUrl: 'https://example.com/invite/abc',
			locale: 'en',
		});
		expect(html).toContain('A &amp; B');
		expect(html).toContain('X &amp; Y');
	});
});

describe('renderInviteReminderEmail — same vector as invite', () => {
	it('escapes hostile inviter/team names', () => {
		const { html } = renderInviteReminderEmail({
			inviterName: XSS_BREAKOUT,
			teamName: XSS_HTML,
			inviteUrl: 'https://example.com/invite/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderMentionEmail — cross-user vector via doc-title or mentioner', () => {
	it('escapes a malicious mentionerName', () => {
		const { html } = renderMentionEmail({
			recipientName: 'Bob',
			mentionerName: XSS_HTML,
			documentTitle: 'Q3 planning',
			documentUrl: 'https://example.com/doc/1',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});

	it('escapes a malicious documentTitle', () => {
		const { html } = renderMentionEmail({
			recipientName: 'Bob',
			mentionerName: 'Alice',
			documentTitle: XSS_SCRIPT,
			documentUrl: 'https://example.com/doc/1',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderCommentEmail — cross-user vector via commenter, title or snippet', () => {
	it('escapes hostile commenterName, documentTitle AND commentSnippet', () => {
		const { html } = renderCommentEmail({
			recipientName: 'Bob',
			commenterName: XSS_HTML,
			documentTitle: XSS_SCRIPT,
			commentSnippet: XSS_BREAKOUT,
			documentUrl: 'https://example.com/doc/1',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderShareEmail — cross-user vector', () => {
	it('escapes sharerName and documentTitle', () => {
		const { html } = renderShareEmail({
			recipientName: 'Bob',
			sharerName: XSS_HTML,
			documentTitle: XSS_SCRIPT,
			shareUrl: 'https://example.com/share/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderWelcomeEmail — self-targeted (lower risk, but pinned)', () => {
	it('escapes userName + teamName even if a user picks a hostile signup display name', () => {
		const { html } = renderWelcomeEmail({
			userName: XSS_HTML,
			teamName: XSS_SCRIPT,
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderEmailChangeEmail — self-targeted', () => {
	it('escapes hostile userName', () => {
		const { html } = renderEmailChangeEmail({
			userName: XSS_HTML,
			confirmUrl: 'https://example.com/confirm/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderEmailChangedNotificationEmail — security alert mail', () => {
	it('escapes hostile userName, previousEmail and newEmail (direct embeds)', () => {
		const { html } = renderEmailChangedNotificationEmail({
			userName: XSS_HTML,
			previousEmail: 'old@example.com',
			newEmail: XSS_SCRIPT,
			supportUrl: 'https://example.com/support',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderAccountDeletionConfirmEmail — self-targeted', () => {
	it('escapes hostile userName', () => {
		const { html } = renderAccountDeletionConfirmEmail({
			userName: XSS_HTML,
			confirmUrl: 'https://example.com/delete/abc',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderExportReadyEmail — self-targeted', () => {
	it('escapes hostile collectionName', () => {
		const { html } = renderExportReadyEmail({
			recipientName: 'Bob',
			exportUrl: 'https://example.com/export/abc.zip',
			collectionName: XSS_HTML,
			locale: 'en',
		});
		expectNoExecutableHtml(html);
	});
});

describe('renderNotificationEmail — generic dispatcher (userName + template escape)', () => {
	it('escapes hostile userName in the heading', () => {
		const { html } = renderNotificationEmail({
			userName: XSS_HTML,
			template: {
				type: 'document_updated',
				actorLabel: 'Alice',
				documentTitle: 'Trusted title',
			},
			actionUrl: 'https://example.com/n/1',
			locale: 'en',
		});
		expect(html.toLowerCase()).not.toMatch(/hi <img/);
		expect(html).toContain('Hi &lt;img');
	});

	it('escapes hostile actorLabel + documentTitle in the template (closes F-14-006)', () => {
		// Pre-F-14-006 this was an open injection vector: the template-string
		// body was embedded raw into `<p>${notifBody}</p>`. We pin it here so
		// any future regression that re-introduces a raw HTML body path
		// trips this assertion.
		const { html } = renderNotificationEmail({
			userName: 'Alice',
			template: {
				type: 'document_updated',
				actorLabel: XSS_HTML,
				documentTitle: XSS_SCRIPT,
			},
			actionUrl: 'https://example.com/n/1',
			locale: 'en',
		});
		expectNoExecutableHtml(html);
		expect(html).toContain('&lt;img');
		expect(html).toContain('&lt;script');
	});

	it('renders bell-feed body in plain text without escape entities (locale-aware)', () => {
		const { text } = renderNotificationEmail({
			userName: 'Alice',
			template: {
				type: 'mention',
				actorLabel: 'Bob',
				documentTitle: 'Quarterly report',
			},
			locale: 'de',
		});
		expect(text).toContain('Bob');
		expect(text).toContain('Quarterly report');
		expect(text).toContain('erwähnt');
		expect(text).not.toContain('&lt;');
	});
});

describe('German locale — full pipeline must also be safe', () => {
	it('escapes XSS even when rendering the German invite template', () => {
		const { html } = renderInviteEmail({
			inviterName: XSS_HTML,
			teamName: XSS_SCRIPT,
			inviteUrl: 'https://example.com/invite/abc',
			locale: 'de',
		});
		expectNoExecutableHtml(html);
	});
});
