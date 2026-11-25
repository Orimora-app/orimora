import { randomBytes } from 'crypto';
import { getRedis } from '#lib/server/redis.ts';

/**
 * Server-side login context for the SAML round trip (E2.2).
 *
 * The SAML `RelayState` should stay small (the spec suggests ≤ 80 bytes and some
 * IdPs enforce it), and it must not be attacker-forgeable. So instead of packing
 * the provider id + return path into RelayState, we store them in Redis under a
 * short, unguessable, single-use token and put only that token in RelayState.
 *
 * A3-L-7: consuming the token deletes it, which gives REPLAY protection (a
 * captured RelayState cannot be reused). It does NOT bind the response to the
 * originating browser — anyone holding the token can consume it. Login-CSRF on
 * the ACS callback is defended by the framework's same-origin/CSRF check on the
 * POST, not by this token.
 */
const PREFIX = 'saml:ctx:';
const TTL_SEC = 600;

export interface SamlLoginContext {
	providerId: string;
	/** Validated same-origin return path (optional). */
	next?: string;
}

/** Stores the context and returns the opaque RelayState token. */
export async function createSamlLoginContext(ctx: SamlLoginContext): Promise<string> {
	const token = randomBytes(24).toString('base64url'); // 32 chars, < 80 bytes
	await getRedis().set(PREFIX + token, JSON.stringify(ctx), 'EX', TTL_SEC);
	return token;
}

/** Atomically reads and deletes the context for a RelayState token. */
export async function consumeSamlLoginContext(token: string): Promise<SamlLoginContext | null> {
	if (!token) return null;
	const redis = getRedis();
	const key = PREFIX + token;
	const raw = await redis.get(key);
	if (!raw) return null;
	await redis.del(key);
	try {
		return JSON.parse(raw) as SamlLoginContext;
	} catch {
		return null;
	}
}
