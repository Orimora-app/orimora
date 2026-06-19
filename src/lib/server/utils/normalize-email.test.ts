import { describe, it, expect } from 'vitest';
import { normalizeEmail } from './normalize-email';

describe('normalizeEmail (C1)', () => {
	it('lowercases the address', () => {
		expect(normalizeEmail('Foo@Example.COM')).toBe('foo@example.com');
	});

	it('trims surrounding whitespace', () => {
		expect(normalizeEmail('  foo@example.com  ')).toBe('foo@example.com');
	});

	it('trims and lowercases together (incl. trailing newline)', () => {
		expect(normalizeEmail('  Foo@Example.com\n')).toBe('foo@example.com');
	});

	it('is idempotent', () => {
		const once = normalizeEmail('  Foo@Example.com ');
		expect(normalizeEmail(once)).toBe(once);
	});

	it('leaves an already-normalized address unchanged', () => {
		expect(normalizeEmail('a@b.co')).toBe('a@b.co');
	});
});
