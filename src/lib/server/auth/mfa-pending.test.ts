import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import { config } from '#lib/server/config.ts';
import { readMfaPending, signMfaPending, verifyMfaPending } from './mfa-pending';

describe('MFA pending cookie (E2.5)', () => {
	it('round-trips a userId', () => {
		const token = signMfaPending('user-123');
		expect(verifyMfaPending(token)).toBe('user-123');
	});

	it('rejects empty / malformed tokens', () => {
		expect(verifyMfaPending(undefined)).toBeNull();
		expect(verifyMfaPending('')).toBeNull();
		expect(verifyMfaPending('garbage')).toBeNull();
	});

	it('rejects a tampered signature', () => {
		const token = signMfaPending('user-123');
		const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
		expect(verifyMfaPending(tampered)).toBeNull();
	});

	it('rejects an expired token', () => {
		const payload = `user-123.${Date.now() - 1000}`;
		const sig = createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
		const expired = `${Buffer.from(payload).toString('base64url')}.${sig}`;
		expect(verifyMfaPending(expired)).toBeNull();
	});

	it('rejects a forged payload (wrong secret)', () => {
		const payload = `attacker.${Date.now() + 60000}`;
		const sig = createHmac('sha256', 'wrong-secret').update(payload).digest('base64url');
		const forged = `${Buffer.from(payload).toString('base64url')}.${sig}`;
		expect(verifyMfaPending(forged)).toBeNull();
	});

	it('should carry how the first factor was passed', () => {
		const token = signMfaPending('user-123', 'oauth_social');
		expect(readMfaPending(token)).toEqual({ userId: 'user-123', authMethod: 'oauth_social' });
	});

	it('should read a cookie without a method as a magic-link sign-in', () => {
		const payload = `user-123.${Date.now() + 60000}`;
		const sig = createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
		const legacy = `${Buffer.from(payload).toString('base64url')}.${sig}`;
		expect(readMfaPending(legacy)).toEqual({ userId: 'user-123', authMethod: 'magic_link' });
	});

	it('should reject a method that never ends in the TOTP step', () => {
		const payload = `user-123.${Date.now() + 60000}.sso`;
		const sig = createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
		const token = `${Buffer.from(payload).toString('base64url')}.${sig}`;
		expect(readMfaPending(token)).toBeNull();
	});
});
