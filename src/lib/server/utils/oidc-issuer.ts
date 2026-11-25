/**
 * Microsoft Entra ID publishes endpoints that are not one tenant but any of
 * them: `common`, `organizations`, `consumers`. A token minted there comes from
 * whichever tenant the user picked, and that tenant's administrator controls
 * the address it claims. Orimora links accounts by issuer, so an issuer must be
 * exactly one tenant.
 */
const ENTRA_HOSTS = [
	'login.microsoftonline.com',
	'login.microsoftonline.us',
	'login.partner.microsoftonline.cn',
	'sts.windows.net',
];
const SHARED_TENANT_SEGMENTS = new Set([
	'common',
	'organizations',
	'consumers',
	// The fixed tenant id behind `consumers` (personal Microsoft accounts).
	'9188040d-6c67-4c5b-b112-36a304b66dad',
]);

/** Message for operators and team admins; names the fix. */
export const SHARED_TENANT_ISSUER_MESSAGE =
	'OIDC issuer must be a single Microsoft Entra tenant (https://login.microsoftonline.com/<tenant-id>/v2.0), not common, organizations or consumers';

/** True when `issuer` is an Entra endpoint that accepts accounts from any tenant. */
export function isSharedTenantIssuer(issuer: string): boolean {
	let url: URL;
	try {
		url = new URL(issuer.trim());
	} catch {
		return false;
	}
	if (!ENTRA_HOSTS.includes(url.hostname.toLowerCase())) return false;
	const tenant = url.pathname.split('/').find((segment) => segment.length > 0);
	return tenant !== undefined && SHARED_TENANT_SEGMENTS.has(tenant.toLowerCase());
}
