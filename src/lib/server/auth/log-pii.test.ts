/**
 * F-01-016 — regression suite for the email pseudonymisation helper.
 * Asserts: deterministic per input, one-way, preserves domain for
 * domain-level forensics, robust against malformed inputs.
 */
import { describe, it, expect } from 'vitest';
import { pseudonymiseEmailForLogs, pseudonymiseIpForLogs } from './log-pii';

describe('pseudonymiseEmailForLogs (F-01-016)', () => {
	it('produces a stable hash for the same email', () => {
		const a = pseudonymiseEmailForLogs('user@example.com');
		const b = pseudonymiseEmailForLogs('user@example.com');
		expect(a).toBe(b);
	});

	it('produces different hashes for different local parts', () => {
		const a = pseudonymiseEmailForLogs('alice@example.com');
		const b = pseudonymiseEmailForLogs('bob@example.com');
		expect(a).not.toBe(b);
	});

	it('preserves the domain in clear', () => {
		const out = pseudonymiseEmailForLogs('user@corporate.example.com');
		expect(out).toMatch(/@corporate\.example\.com$/);
	});

	it('treats case-equivalent addresses as the same identity', () => {
		const a = pseudonymiseEmailForLogs('User@Example.Com');
		const b = pseudonymiseEmailForLogs('user@example.com');
		expect(a).toBe(b);
	});

	it('trims surrounding whitespace', () => {
		const a = pseudonymiseEmailForLogs('  user@example.com  ');
		const b = pseudonymiseEmailForLogs('user@example.com');
		expect(a).toBe(b);
	});

	it('does not contain the original local-part anywhere in the output', () => {
		const out = pseudonymiseEmailForLogs('alice@example.com');
		expect(out).not.toContain('alice');
	});

	it('returns a fixed 16-hex-char prefix', () => {
		const out = pseudonymiseEmailForLogs('user@example.com');
		const prefix = out.split('@')[0];
		expect(prefix).toMatch(/^[0-9a-f]{16}$/);
	});

	it('handles addresses without an @ sign (hash only)', () => {
		const out = pseudonymiseEmailForLogs('not-an-email');
		expect(out).toMatch(/^[0-9a-f]{16}$/);
		expect(out).not.toContain('@');
		expect(out).not.toContain('not-an-email');
	});

	it('handles the empty string with an obvious marker', () => {
		expect(pseudonymiseEmailForLogs('')).toBe('<empty>');
	});

	it('handles addresses with multiple @ signs by splitting on the LAST one', () => {
		const out = pseudonymiseEmailForLogs('user@local@example.com');
		expect(out).toMatch(/@example\.com$/);
	});
});

describe('pseudonymiseIpForLogs (A3-L-18)', () => {
	it('is stable per IP and correlatable across log lines', () => {
		expect(pseudonymiseIpForLogs('203.0.113.7')).toBe(pseudonymiseIpForLogs('203.0.113.7'));
	});

	it('differs for different IPs', () => {
		expect(pseudonymiseIpForLogs('203.0.113.7')).not.toBe(pseudonymiseIpForLogs('203.0.113.8'));
	});

	it('never contains the raw IP and is a 16-hex token', () => {
		const out = pseudonymiseIpForLogs('203.0.113.7');
		expect(out).not.toContain('203.0.113.7');
		expect(out).toMatch(/^[0-9a-f]{16}$/);
	});

	it('handles IPv6 and the empty marker', () => {
		expect(pseudonymiseIpForLogs('2001:db8::1')).toMatch(/^[0-9a-f]{16}$/);
		expect(pseudonymiseIpForLogs('')).toBe('<empty>');
	});
});
