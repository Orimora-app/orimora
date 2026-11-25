import { describe, expect, it } from 'vitest';
import { isSharedTenantIssuer } from './oidc-issuer';

describe('isSharedTenantIssuer', () => {
	it.each([
		'https://login.microsoftonline.com/common/v2.0',
		'https://login.microsoftonline.com/organizations/v2.0',
		'https://login.microsoftonline.com/consumers/v2.0',
		'https://login.microsoftonline.com/common',
		'https://LOGIN.MICROSOFTONLINE.COM/Common/v2.0/',
		'https://login.microsoftonline.us/organizations/v2.0',
		'https://login.partner.microsoftonline.cn/common/v2.0',
		'https://sts.windows.net/common/',
		'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
	])('should flag %s', (issuer) => {
		expect(isSharedTenantIssuer(issuer)).toBe(true);
	});

	it.each([
		'https://login.microsoftonline.com/3f2a1c9e-8b7d-4e6f-a5c4-1d2e3f4a5b6c/v2.0',
		'https://login.microsoftonline.com/contoso.onmicrosoft.com/v2.0',
		'https://accounts.google.com',
		'https://idp.example.com/common/v2.0',
		'https://idp.example.com',
		'not a url',
		'',
	])('should accept %s', (issuer) => {
		expect(isSharedTenantIssuer(issuer)).toBe(false);
	});
});
