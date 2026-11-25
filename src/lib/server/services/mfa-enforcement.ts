import type { DbOrTx } from '#lib/server/db/index.ts';
import { hasStepUpFactor } from '#lib/server/auth/step-up.ts';

/**
 * Team-enforced MFA (hard gate) — the single "is the gate blocking this user"
 * predicate. See `internal/team-enforced-mfa-design.md`.
 *
 * Returns true when the user must be redirected to the mandatory-enrollment
 * page before using the app. The policy (confirmed 2026-05-31):
 *
 *   - Gate off (`!enforceMfa`)            → never blocking.
 *   - SSO login (`authMethod === 'sso'`)  → exempt; MFA is delegated to the IdP.
 *     A3-L-1: `'sso'` now means SSO where the IdP ASSERTED MFA (amr/AuthnContext).
 *     A single-factor SSO login is recorded as `'sso_no_mfa'`, which is NOT
 *     matched here → it falls through to the strong-factor check below.
 *   - Otherwise blocking iff the user holds NO strong factor
 *     (`hasStepUpFactor` = TOTP enrolled OR ≥1 passkey).
 *
 * A passkey login already implies a passkey factor, so passkey users pass; only
 * magic-link-only users without a local factor are gated.
 */
export async function isMfaGateBlocking(
	db: DbOrTx,
	params: { enforceMfa: boolean; userId: string; authMethod: string | null }
): Promise<boolean> {
	if (!params.enforceMfa) return false;
	if (params.authMethod === 'sso') return false;
	return !(await hasStepUpFactor(db, params.userId));
}
