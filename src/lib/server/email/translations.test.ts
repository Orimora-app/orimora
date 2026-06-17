import { describe, it, expect } from 'vitest';
import { emailT } from './translations';

/**
 * F-14-001 — Mail-XSS regression suite.
 *
 * `emailT()` is used in every transactional email to merge translation
 * templates with user-supplied data (names, doc titles, team names). The
 * original implementation did plain `replaceAll('{key}', value)` without
 * HTML-escape, so a username like `<img src=x onerror=...>` ended up in the
 * rendered HTML body verbatim — classic Mail-HTML-Injection, with a
 * cross-user attack surface via the invite/mention/comment flows.
 *
 * These tests pin the new contract: `emailT()` is **safe by default** for
 * HTML and provides an explicit `'text'` mode for plain-text bodies and
 * subjects.
 */
describe('emailT (F-14-001 — HTML escape contract)', () => {
	const XSS_NAME = '<img src=x onerror=alert(1)>';
	const XSS_TITLE = '<script>alert("pwn")</script>';
	const AMP_IN_NAME = 'A&B Corp';
	const QUOTE_IN_NAME = 'O\'Reilly "Inc"';

	describe('default mode (html) — safe by default', () => {
		it('escapes < and > in placeholder values for HTML bodies', () => {
			const out = emailT('en', 'invite_body', { inviterName: XSS_NAME, teamName: 'Acme' });
			// The exact bytes `<img` must never appear as an executable tag;
			// after escape they are visible as plain text `&lt;img …&gt;`.
			expect(out).not.toContain('<img');
			expect(out).toContain('&lt;img');
			expect(out).toContain('&gt;');
		});

		it('escapes <script> in document title placeholders', () => {
			const out = emailT('en', 'mention_body', {
				mentionerName: 'Alice',
				documentTitle: XSS_TITLE,
			});
			expect(out).not.toContain('<script>');
			expect(out).toContain('&lt;script&gt;');
		});

		it('escapes ampersand to &amp; (not a double-encoded mess)', () => {
			const out = emailT('en', 'invite_body', { inviterName: AMP_IN_NAME, teamName: 'X' });
			expect(out).toContain('A&amp;B Corp');
			expect(out).not.toContain('A&amp;amp;B');
		});

		it('escapes quotes to &quot; and &#39; so attribute injection fails', () => {
			const out = emailT('en', 'invite_body', { inviterName: QUOTE_IN_NAME, teamName: 'X' });
			expect(out).not.toMatch(/inviter[N|n]ame[^&]*"/);
			expect(out).toContain('&quot;');
			expect(out).toContain('&#39;');
		});

		it('preserves <strong>/<em> tags from the static template (not from params)', () => {
			const out = emailT('en', 'invite_body', { inviterName: 'Alice', teamName: 'Acme' });
			expect(out).toContain('<strong>Alice</strong>');
			expect(out).toContain('<strong>Acme</strong>');
		});

		it('handles missing params gracefully (no crash, no leaked placeholder)', () => {
			const out = emailT('en', 'magic_link_body');
			expect(out).toBeTruthy();
			expect(out).not.toContain('{');
		});
	});

	describe('text mode — for plain-text bodies and subjects', () => {
		it('strips HTML tags from the template (so <strong> does not leak)', () => {
			const out = emailT(
				'en',
				'invite_body',
				{ inviterName: 'Alice', teamName: 'Acme' },
				'text'
			);
			expect(out).not.toContain('<strong>');
			expect(out).not.toContain('</strong>');
			expect(out).toContain('Alice');
			expect(out).toContain('Acme');
		});

		it('does NOT HTML-escape placeholder values (text bodies render raw)', () => {
			const out = emailT(
				'en',
				'invite_body',
				{ inviterName: AMP_IN_NAME, teamName: 'X' },
				'text'
			);
			expect(out).toContain('A&B Corp');
			expect(out).not.toContain('A&amp;B');
		});

		it('keeps subjects readable (no &amp; clutter in mail-client subject lines)', () => {
			const out = emailT(
				'en',
				'welcome_subject',
				{ userName: 'A', teamName: 'A&B Corp' },
				'text'
			);
			expect(out).toBe('Welcome to A&B Corp on Orimora');
		});

		it('still neutralises injection attempts (tags from injected values get stripped too)', () => {
			const out = emailT(
				'en',
				'invite_body',
				{ inviterName: XSS_NAME, teamName: 'Acme' },
				'text'
			);
			expect(out).not.toContain('<img');
			expect(out).not.toContain('onerror=');
		});
	});

	describe('locale fallback', () => {
		it('falls back to English for unknown locales', () => {
			const out = emailT('xx-fake', 'magic_link_subject');
			expect(out).toBe('Your sign-in link');
		});

		it('resolves the German variant when locale is "de"', () => {
			const out = emailT('de', 'magic_link_subject');
			expect(out).toBe('Dein Anmelde-Link');
		});

		it('escapes placeholder values in the German variant too', () => {
			const out = emailT('de', 'invite_body', { inviterName: XSS_NAME, teamName: 'Acme' });
			expect(out).not.toContain('<img');
			expect(out).toContain('&lt;img');
		});
	});
});
