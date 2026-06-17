import { describe, it, expect } from 'vitest';
import {
	oidcClaimsIndicateMfa,
	samlAuthnContextIndicatesMfa,
	extractSamlAuthnContextClassRef,
} from './mfa-signal';

describe('oidcClaimsIndicateMfa', () => {
	it('should return true when amr explicitly contains mfa', () => {
		expect(oidcClaimsIndicateMfa({ amr: ['pwd', 'mfa'] })).toBe(true);
	});

	it('should be case-insensitive on the mfa token', () => {
		expect(oidcClaimsIndicateMfa({ amr: ['MFA'] })).toBe(true);
	});

	it('should return true for a second factor alongside another method', () => {
		expect(oidcClaimsIndicateMfa({ amr: ['pwd', 'otp'] })).toBe(true);
		expect(oidcClaimsIndicateMfa({ amr: ['pwd', 'hwk'] })).toBe(true);
	});

	it('should return false for a single second factor with no other method', () => {
		// One method only — no proof a *second* factor was added.
		expect(oidcClaimsIndicateMfa({ amr: ['otp'] })).toBe(false);
	});

	it('should return false for password-only login', () => {
		expect(oidcClaimsIndicateMfa({ amr: ['pwd'] })).toBe(false);
	});

	it('should return false when amr is missing or not an array', () => {
		expect(oidcClaimsIndicateMfa({})).toBe(false);
		expect(oidcClaimsIndicateMfa({ amr: 'mfa' })).toBe(false);
		expect(oidcClaimsIndicateMfa({ amr: null })).toBe(false);
	});

	it('should not treat two non-factor methods as MFA', () => {
		expect(oidcClaimsIndicateMfa({ amr: ['pwd', 'user'] })).toBe(false);
	});
});

describe('samlAuthnContextIndicatesMfa', () => {
	it('should recognise standard multi-factor AuthnContext classes', () => {
		expect(
			samlAuthnContextIndicatesMfa(
				'urn:oasis:names:tc:SAML:2.0:ac:classes:MobileTwoFactorContract'
			)
		).toBe(true);
		expect(
			samlAuthnContextIndicatesMfa('urn:oasis:names:tc:SAML:2.0:ac:classes:SmartcardPKI')
		).toBe(true);
	});

	it('should recognise the Azure AD multi-auth class', () => {
		expect(
			samlAuthnContextIndicatesMfa('http://schemas.microsoft.com/claims/multipleauthn')
		).toBe(true);
	});

	it('should be case-insensitive and trim whitespace', () => {
		expect(
			samlAuthnContextIndicatesMfa('  HTTP://SCHEMAS.MICROSOFT.COM/CLAIMS/MULTIPLEAUTHN  ')
		).toBe(true);
	});

	it('should return false for password-protected transport (single factor)', () => {
		expect(
			samlAuthnContextIndicatesMfa(
				'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport'
			)
		).toBe(false);
	});

	it('should return false for null/undefined/empty', () => {
		expect(samlAuthnContextIndicatesMfa(null)).toBe(false);
		expect(samlAuthnContextIndicatesMfa(undefined)).toBe(false);
		expect(samlAuthnContextIndicatesMfa('')).toBe(false);
	});
});

describe('extractSamlAuthnContextClassRef', () => {
	it('should pull the first AuthnContextClassRef value out of assertion XML', () => {
		const xml = `<saml:AuthnContext>
			<saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:SmartcardPKI</saml:AuthnContextClassRef>
		</saml:AuthnContext>`;
		expect(extractSamlAuthnContextClassRef(xml)).toBe(
			'urn:oasis:names:tc:SAML:2.0:ac:classes:SmartcardPKI'
		);
	});

	it('should handle namespace-less and attribute-bearing tags', () => {
		expect(
			extractSamlAuthnContextClassRef(
				'<AuthnContextClassRef xmlns="x">http://schemas.microsoft.com/claims/multipleauthn</AuthnContextClassRef>'
			)
		).toBe('http://schemas.microsoft.com/claims/multipleauthn');
	});

	it('should return null when no class ref is present or input is undefined', () => {
		expect(extractSamlAuthnContextClassRef('<saml:Assertion></saml:Assertion>')).toBeNull();
		expect(extractSamlAuthnContextClassRef(undefined)).toBeNull();
	});

	it('should end-to-end gate an MFA assertion as MFA and a plain one as not', () => {
		const mfaXml =
			'<AuthnContextClassRef>http://schemas.microsoft.com/claims/multipleauthn</AuthnContextClassRef>';
		const plainXml =
			'<AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</AuthnContextClassRef>';
		expect(samlAuthnContextIndicatesMfa(extractSamlAuthnContextClassRef(mfaXml))).toBe(true);
		expect(samlAuthnContextIndicatesMfa(extractSamlAuthnContextClassRef(plainXml))).toBe(false);
	});
});
