import {
	generateRegistrationOptions,
	verifyRegistrationResponse,
	generateAuthenticationOptions,
	verifyAuthenticationResponse,
	type VerifiedRegistrationResponse,
	type VerifiedAuthenticationResponse,
} from '@simplewebauthn/server';
import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';

type AuthenticatorTransport =
	'ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb';
import { webauthnCredentials, users } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

function getRpId(): string {
	try {
		return new URL(config.appUrl).hostname;
	} catch {
		return 'localhost';
	}
}

/** The relying-party ID passkeys are registered for and verified against. */
export function currentRpId(): string {
	return getRpId();
}

/**
 * Rows that can be used on this instance: registered for the current hostname,
 * or registered before `rp_id` existed (unknown, stamped on the next successful
 * use). A passkey of another hostname is kept but is not a factor here — it can
 * never produce a valid assertion for this relying party (PK-H-1).
 *
 * Every reader that asks "does this user have a passkey?" goes through this.
 */
export function usablePasskeyPredicate(): SQL {
	// `or()` only returns undefined when called without conditions.
	return or(isNull(webauthnCredentials.rpId), eq(webauthnCredentials.rpId, getRpId())) as SQL;
}

function getRpName(): string {
	return 'Orimora';
}

/**
 * A passkey signs in on its own and counts as the second factor, so the
 * authenticator must verify the user (biometrics or PIN). The verify calls
 * reject an answer without it; asking for anything weaker lets an
 * authenticator skip the check and then fail on the server.
 */
const USER_VERIFICATION = 'required';

function getOrigin(): string {
	return config.appUrl.replace(/\/$/, '');
}

export async function generatePasskeyRegistrationOptions(
	db: DbOrTx,
	userId: string,
	userEmail: string
) {
	const existing = await db
		.select({
			credentialId: webauthnCredentials.credentialId,
			transports: webauthnCredentials.transports,
		})
		.from(webauthnCredentials)
		.where(and(eq(webauthnCredentials.userId, userId), usablePasskeyPredicate()));

	const excludeCredentials = existing.map((c) => ({
		id: c.credentialId,
		transports: (c.transports as AuthenticatorTransport[] | null) ?? undefined,
	}));

	return generateRegistrationOptions({
		rpName: getRpName(),
		rpID: getRpId(),
		userName: userEmail,
		attestationType: 'none',
		excludeCredentials,
		authenticatorSelection: {
			residentKey: 'preferred',
			userVerification: USER_VERIFICATION,
		},
	});
}

export async function verifyAndSavePasskey(
	db: DbOrTx,
	userId: string,
	expectedChallenge: string,
	response: unknown,
	name?: string
): Promise<{ credentialId: string }> {
	const verification: VerifiedRegistrationResponse = await verifyRegistrationResponse({
		response: response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
		expectedChallenge,
		expectedOrigin: getOrigin(),
		expectedRPID: getRpId(),
	});

	if (!verification.verified || !verification.registrationInfo) {
		throw new Error('Passkey verification failed');
	}

	const { credential, credentialDeviceType } = verification.registrationInfo;
	const credentialId = credential.id;
	const publicKey = Buffer.from(credential.publicKey).toString('base64url');

	await db.insert(webauthnCredentials).values({
		userId,
		credentialId,
		publicKey,
		counter: credential.counter,
		// F-05-016: jsonb column — store the array directly.
		transports: credential.transports ?? null,
		discoverable: credentialDeviceType === 'multiDevice',
		name: name ?? 'Passkey',
		rpId: getRpId(),
	});

	return { credentialId };
}

/**
 * A3-M-9: deterministic per-email decoy credential id. Returned when an email
 * resolves to no account or no passkeys, so the `allowCredentials` shape is
 * identical to a real account's — no user enumeration. The decoy never matches a
 * real authenticator (auth fails as it would for any non-passkey user), and is
 * HMAC-keyed so an attacker cannot recompute it to tell decoy from real.
 */
function decoyCredentialId(email: string): string {
	return createHmac('sha256', config.sessionSecret)
		.update(`passkey-decoy:${normalizeEmail(email)}`)
		.digest('base64url');
}

export async function generatePasskeyAuthenticationOptions(db: DbOrTx, email?: string) {
	let allowCredentials: { id: string; transports?: AuthenticatorTransport[] }[] | undefined;

	if (email) {
		const [user] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, normalizeEmail(email)))
			.limit(1);

		if (user) {
			const creds = await db
				.select({
					credentialId: webauthnCredentials.credentialId,
					transports: webauthnCredentials.transports,
				})
				.from(webauthnCredentials)
				.where(and(eq(webauthnCredentials.userId, user.id), usablePasskeyPredicate()));

			allowCredentials = creds.map((c) => ({
				id: c.credentialId,
				transports: (c.transports as AuthenticatorTransport[] | null) ?? undefined,
			}));
		}

		// No account or no passkeys → return a decoy so the response shape does
		// not reveal whether this email has a passkey.
		if (!allowCredentials || allowCredentials.length === 0) {
			allowCredentials = [{ id: decoyCredentialId(email) }];
		}
	}

	return generateAuthenticationOptions({
		rpID: getRpId(),
		allowCredentials,
		userVerification: USER_VERIFICATION,
	});
}

export async function verifyPasskeyAuthentication(
	db: DbOrTx,
	expectedChallenge: string,
	response: unknown
): Promise<{ userId: string }> {
	const authResponse = response as Parameters<typeof verifyAuthenticationResponse>[0]['response'];
	const credentialId = authResponse.id;

	const [credential] = await db
		.select()
		.from(webauthnCredentials)
		.where(eq(webauthnCredentials.credentialId, credentialId))
		.limit(1);

	if (!credential) {
		throw new Error('Unknown credential');
	}

	const verification: VerifiedAuthenticationResponse = await verifyAuthenticationResponse({
		response: authResponse,
		expectedChallenge,
		expectedOrigin: getOrigin(),
		expectedRPID: getRpId(),
		credential: {
			id: credential.credentialId,
			publicKey: Buffer.from(credential.publicKey, 'base64url'),
			counter: credential.counter,
			transports: (credential.transports as AuthenticatorTransport[] | null) ?? undefined,
		},
	});

	if (!verification.verified) {
		throw new Error('Authentication verification failed');
	}

	await db
		.update(webauthnCredentials)
		.set({
			counter: verification.authenticationInfo.newCounter,
			lastUsedAt: new Date(),
			// The verified assertion proves the binding to this relying party;
			// stamps rows registered before `rp_id` existed.
			rpId: getRpId(),
		})
		.where(eq(webauthnCredentials.id, credential.id));

	return { userId: credential.userId };
}

export interface PasskeySummary {
	id: string;
	name: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	/** Set when the passkey belongs to another hostname and cannot be used here. */
	foreignRpId: string | null;
}

/** All passkeys of the user, including those of another hostname (marked). */
export async function listUserPasskeys(db: DbOrTx, userId: string): Promise<PasskeySummary[]> {
	const rows = await db
		.select({
			id: webauthnCredentials.id,
			name: webauthnCredentials.name,
			createdAt: webauthnCredentials.createdAt,
			lastUsedAt: webauthnCredentials.lastUsedAt,
			rpId: webauthnCredentials.rpId,
		})
		.from(webauthnCredentials)
		.where(eq(webauthnCredentials.userId, userId));

	const current = getRpId();
	return rows.map(({ rpId, ...row }) => ({
		...row,
		foreignRpId: rpId !== null && rpId !== current ? rpId : null,
	}));
}

/**
 * Deletes a passkey owned by `userId`.
 *
 * SECURITY: The userId MUST be part of the WHERE clause (not a post-DELETE
 * JS check) — otherwise any authenticated user could delete arbitrary
 * passkeys by ID (IDOR). See audit finding F-01-001.
 */
export async function deletePasskey(
	db: DbOrTx,
	userId: string,
	passkeyId: string
): Promise<boolean> {
	const result = await db
		.delete(webauthnCredentials)
		.where(and(eq(webauthnCredentials.id, passkeyId), eq(webauthnCredentials.userId, userId)))
		.returning({ id: webauthnCredentials.id });

	return result.length > 0;
}

/**
 * Renames a passkey owned by `userId`.
 *
 * SECURITY: See note on deletePasskey — userId is enforced in the WHERE
 * clause to prevent IDOR (audit finding F-01-002).
 */
export async function renamePasskey(
	db: DbOrTx,
	userId: string,
	passkeyId: string,
	name: string
): Promise<boolean> {
	const result = await db
		.update(webauthnCredentials)
		.set({ name })
		.where(and(eq(webauthnCredentials.id, passkeyId), eq(webauthnCredentials.userId, userId)))
		.returning({ id: webauthnCredentials.id });

	return result.length > 0;
}
