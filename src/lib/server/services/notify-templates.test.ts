import { describe, it, expect } from 'vitest';
import { renderNotifyTemplate, notificationTypeFor, type NotifyTemplate } from './notify-templates';

/**
 * F-14-006 regression tests.
 *
 * Pins two contracts that the notification pipeline depends on:
 *   1. HTML-mode rendering MUST escape every placeholder so a hostile
 *      `actorLabel`/`documentTitle`/`collectionName`/etc. cannot inject
 *      `<script>` or `<img onerror=…>` into the mail body.
 *   2. Text-mode rendering MUST leave placeholders unescaped (so the
 *      bell-feed UI doesn't show literal `&amp;`).
 *
 * Plus: every variant of the discriminated union must map to a real
 * `notification_type` enum value — the test enumerates all variants and
 * fails the build if `notificationTypeFor` ever forgets to handle one.
 */

const XSS_HTML = '<img src=x onerror=alert(1)>';
const XSS_SCRIPT = '<script>alert(2)</script>';

describe('renderNotifyTemplate — html-mode escapes placeholders', () => {
	it('escapes hostile actorLabel + documentTitle for mention', () => {
		const html = renderNotifyTemplate(
			{ type: 'mention', actorLabel: XSS_HTML, documentTitle: XSS_SCRIPT },
			'en',
			'html'
		);
		expect(html).toContain('&lt;img');
		expect(html).toContain('&lt;script');
		expect(html).not.toMatch(/<img|<script/i);
	});

	it('escapes hostile collectionName for collection_updated', () => {
		const html = renderNotifyTemplate(
			{ type: 'collection_updated', actorLabel: 'Alice', collectionName: XSS_HTML },
			'en',
			'html'
		);
		expect(html).toContain('&lt;img');
		expect(html).not.toMatch(/<img/i);
	});

	it('escapes hostile badgeName for badge_earned', () => {
		const html = renderNotifyTemplate(
			{ type: 'badge_earned', emoji: '🏆', badgeName: XSS_SCRIPT },
			'en',
			'html'
		);
		expect(html).toContain('&lt;script');
		expect(html).not.toMatch(/<script/i);
	});

	it('coerces numeric params and escapes nothing harmful (level_up)', () => {
		const html = renderNotifyTemplate({ type: 'level_up', level: 7 }, 'en', 'html');
		expect(html).toMatch(/level 7\./);
		expect(html).not.toMatch(/<|>/);
	});
});

describe('renderNotifyTemplate — text-mode contract', () => {
	it('passes plain params through without entity escapes', () => {
		const text = renderNotifyTemplate(
			{ type: 'mention', actorLabel: 'Alice & Bob', documentTitle: 'Q1 report' },
			'en',
			'text'
		);
		expect(text).toContain('Alice & Bob');
		expect(text).toContain('Q1 report');
		expect(text).not.toContain('&amp;');
	});

	it('strips any HTML tags out of the final output (bell-feed must stay text-only)', () => {
		// Defense-in-Depth: even if a future template author embeds
		// `<strong>{name}</strong>` for the html-mode visual emphasis,
		// the text-mode renderer must guarantee a tag-free body so the
		// bell feed (and web-push) never accidentally show raw tags.
		// This also means a hostile `<draft>` value in a param gets
		// stripped — which is fine because that path is XSS-safe.
		const text = renderNotifyTemplate(
			{ type: 'mention', actorLabel: 'Bob', documentTitle: 'Q1 <draft>' },
			'en',
			'text'
		);
		expect(text).not.toMatch(/<|>/);
		expect(text).toContain('Bob');
	});
});

describe('renderNotifyTemplate — locale fallback', () => {
	it('renders English for unknown locales', () => {
		const en = renderNotifyTemplate(
			{ type: 'mention', actorLabel: 'A', documentTitle: 'T' },
			'fr', // unsupported
			'text'
		);
		// English template: 'mentioned you'
		expect(en).toContain('mentioned you');
	});

	it('renders German when locale=de', () => {
		const de = renderNotifyTemplate(
			{ type: 'mention', actorLabel: 'A', documentTitle: 'T' },
			'de',
			'text'
		);
		expect(de).toContain('erwähnt');
	});
});

describe('renderNotifyTemplate — collection_archived branches', () => {
	it('uses the archived template when archived=true', () => {
		const en = renderNotifyTemplate(
			{
				type: 'collection_archived',
				actorLabel: 'Alice',
				collectionName: 'Engineering',
				archived: true,
			},
			'en',
			'text'
		);
		expect(en).toMatch(/archived collection/);
	});

	it('uses the restored template when archived=false', () => {
		const en = renderNotifyTemplate(
			{
				type: 'collection_archived',
				actorLabel: 'Alice',
				collectionName: 'Engineering',
				archived: false,
			},
			'en',
			'text'
		);
		expect(en).toMatch(/restored collection/);
	});
});

describe('notificationTypeFor — maps every template variant', () => {
	// Enumerate every variant exactly once; if a new template gets added
	// to NotifyTemplate without a notificationTypeFor branch, exhaustiveness
	// check in the function body will trip a TypeScript error, and this
	// table-driven test catches runtime drift if someone widens types.
	const cases: { tpl: NotifyTemplate; expected: string }[] = [
		{
			tpl: { type: 'mention', actorLabel: 'A', documentTitle: 'T' },
			expected: 'document_mentioned',
		},
		{
			tpl: { type: 'comment_reply', actorLabel: 'A', documentTitle: 'T' },
			expected: 'comment_reply',
		},
		{
			tpl: { type: 'comment_new', actorLabel: 'A', documentTitle: 'T' },
			expected: 'comment_new',
		},
		{
			tpl: { type: 'document_updated', actorLabel: 'A', documentTitle: 'T' },
			expected: 'document_updated',
		},
		{
			tpl: { type: 'document_published', actorLabel: 'A', documentTitle: 'T' },
			expected: 'document_published',
		},
		{
			tpl: { type: 'collection_updated', actorLabel: 'A', collectionName: 'C' },
			expected: 'collection_updated',
		},
		{
			tpl: {
				type: 'collection_archived',
				actorLabel: 'A',
				collectionName: 'C',
				archived: true,
			},
			expected: 'collection_updated',
		},
		{
			tpl: { type: 'invite_accepted', actorLabel: 'A' },
			expected: 'invite_accepted',
		},
		{
			tpl: { type: 'member_joined', actorLabel: 'A', teamName: 'T' },
			expected: 'member_joined',
		},
		{
			tpl: { type: 'badge_earned', emoji: '🏆', badgeName: 'N' },
			expected: 'badge_earned',
		},
		{ tpl: { type: 'level_up', level: 5 }, expected: 'level_up' },
		{ tpl: { type: 'streak_milestone', days: 7 }, expected: 'streak_milestone' },
	];

	for (const { tpl, expected } of cases) {
		it(`maps ${tpl.type} → ${expected}`, () => {
			expect(notificationTypeFor(tpl)).toBe(expected);
		});
	}
});
