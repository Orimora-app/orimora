/**
 * Builds an unsigned ID token for sign-in tests. The callbacks do not check the
 * signature (the token comes straight from the token endpoint), so the claims
 * are what is under test.
 */
export function makeIdToken(claims: Record<string, unknown>): string {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.signature`;
}
