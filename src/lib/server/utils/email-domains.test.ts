import { describe, expect, it } from 'vitest';
import {
	emailDomain,
	emailDomainAllowed,
	parseCsvDomains,
	ssoDomainAllowed,
} from './email-domains';

describe('emailDomainAllowed (E1.1)', () => {
	it('allows any email when no restriction is set', () => {
		expect(emailDomainAllowed('a@x.com', null)).toBe(true);
		expect(emailDomainAllowed('a@x.com', [])).toBe(true);
	});

	it('enforces the domain list case-insensitively', () => {
		expect(emailDomainAllowed('a@Acme.com', ['acme.com'])).toBe(true);
		expect(emailDomainAllowed('a@evil.com', ['acme.com'])).toBe(false);
		expect(emailDomainAllowed('not-an-email', ['acme.com'])).toBe(false);
	});
});

describe('ssoDomainAllowed', () => {
	it('should refuse everyone when no list is set', () => {
		expect(ssoDomainAllowed('a@acme.com', null)).toBe(false);
		expect(ssoDomainAllowed('a@acme.com', [])).toBe(false);
	});

	it('should accept only addresses of a listed domain', () => {
		expect(ssoDomainAllowed('a@Acme.com', ['acme.com'])).toBe(true);
		expect(ssoDomainAllowed('a@sub.acme.com', ['acme.com'])).toBe(false);
		expect(ssoDomainAllowed('a@evil.com', ['acme.com'])).toBe(false);
		expect(ssoDomainAllowed('acme.com', ['acme.com'])).toBe(false);
	});
});

describe('parseCsvDomains and emailDomain', () => {
	it('should parse a comma-separated list and treat an empty one as none', () => {
		expect(parseCsvDomains(' Acme.com, acme.de ,')).toEqual(['acme.com', 'acme.de']);
		expect(parseCsvDomains('')).toBeNull();
		expect(parseCsvDomains(null)).toBeNull();
	});

	it('should take the part after the last @', () => {
		expect(emailDomain('a@b@Acme.com')).toBe('acme.com');
		expect(emailDomain('nobody')).toBeNull();
		expect(emailDomain('a@')).toBeNull();
	});
});
