import { describe, it, expect } from 'vitest';
import type { Profile } from '@node-saml/node-saml';
import { extractSamlEmail, extractSamlName } from './profile';

function profile(overrides: Partial<Profile>): Profile {
	return {
		issuer: 'idp',
		nameID: '',
		nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
		...overrides,
	} as Profile;
}

describe('extractSamlEmail (E2.2)', () => {
	it('prefers the configured email attribute', () => {
		const p = profile({ email: 'attr@example.com', work_email: 'Work@Example.com' } as never);
		expect(extractSamlEmail(p, 'work_email')).toBe('work@example.com');
	});

	it('falls back to email / mail attributes', () => {
		expect(extractSamlEmail(profile({ email: 'a@x.com' }))).toBe('a@x.com');
		expect(extractSamlEmail(profile({ mail: 'b@x.com' }))).toBe('b@x.com');
	});

	it('uses the NameID when it is an email-format identifier', () => {
		const p = profile({
			nameID: 'user@corp.com',
			nameIDFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
		});
		expect(extractSamlEmail(p)).toBe('user@corp.com');
	});

	it('accepts a NameID that simply is an email even without the format', () => {
		expect(extractSamlEmail(profile({ nameID: 'plain@corp.com' }))).toBe('plain@corp.com');
	});

	it('returns null when no valid email is present', () => {
		expect(extractSamlEmail(profile({ nameID: 'not-an-email' }))).toBeNull();
		expect(extractSamlEmail(profile({ email: 'nope' }))).toBeNull();
	});

	it('lower-cases the resolved address', () => {
		expect(extractSamlEmail(profile({ email: 'MiXeD@Example.COM' }))).toBe('mixed@example.com');
	});

	it('extractSamlName picks a display name when available', () => {
		expect(extractSamlName(profile({ displayName: 'Jane Doe' } as never))).toBe('Jane Doe');
		expect(extractSamlName(profile({}))).toBeUndefined();
	});
});
