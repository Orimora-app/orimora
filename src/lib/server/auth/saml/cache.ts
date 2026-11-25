import type { CacheProvider } from '@node-saml/node-saml';
import { getRedis } from '#lib/server/redis.ts';

/**
 * Redis-backed cache for node-saml's `InResponseTo` validation (E2.2).
 *
 * node-saml records each outgoing AuthnRequest id here at login and checks it at
 * the ACS, so a SAML Response is only accepted if it answers a request WE issued
 * (replay + unsolicited-response defence, design §5.6). Backed by Redis so it
 * works across instances and survives restarts. Entries expire after 10 min.
 */
const PREFIX = 'saml:inresponseto:';
const TTL_SEC = 600;

export function redisSamlCache(): CacheProvider {
	return {
		async saveAsync(key: string, value: string) {
			await getRedis().set(PREFIX + key, value, 'EX', TTL_SEC);
			return { value, createdAt: Date.now() };
		},
		async getAsync(key: string) {
			return getRedis().get(PREFIX + key);
		},
		async removeAsync(key: string | null) {
			if (!key) return null;
			await getRedis().del(PREFIX + key);
			return key;
		},
	};
}
