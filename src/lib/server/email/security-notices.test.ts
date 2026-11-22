import { describe, expect, it } from 'vitest';
import { renderMfaResetNotificationEmail } from './security-notices';

describe('renderMfaResetNotificationEmail', () => {
	const base = { userName: 'Ada', securityUrl: 'https://wiki.example.com/settings/security' };

	it('says what happened and where to go, in English', () => {
		const { subject, html, text } = renderMfaResetNotificationEmail({ ...base, locale: 'en' });

		expect(subject).toContain('second factor was reset');
		expect(text).toContain('Hi Ada');
		expect(text).toContain(base.securityUrl);
		expect(html).toContain(base.securityUrl);
	});

	it('is written in the recipient’s language, without dashes as punctuation', () => {
		const { subject, text } = renderMfaResetNotificationEmail({ ...base, locale: 'de' });

		expect(subject).toContain('zweiter Faktor');
		expect(text).toContain('Hallo Ada');
		expect(text).not.toMatch(/[—–]/);
	});

	it('escapes a hostile display name', () => {
		const { html } = renderMfaResetNotificationEmail({
			...base,
			userName: '<img src=x onerror=alert(1)>',
			locale: 'en',
		});

		expect(html).not.toContain('<img src=x');
	});
});
