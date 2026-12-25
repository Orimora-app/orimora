import type { SessionUser } from '#lib/server/auth/session.ts';
import type { PermissionLevel } from '#lib/server/db/schema/index.ts';
import type { Capability } from './capabilities';

export type { Capability };

export interface ResourceContext {
	type: 'collection' | 'document' | 'tag';
	/** Effective permission the user has on this specific resource (null = no explicit perm). */
	effectivePermission: PermissionLevel | null;
	/** Whether the user is the creator/owner of this resource. */
	isOwner?: boolean;
}

/**
 * Lightweight user representation for capability checks.
 * Passed in from request context; capabilities must have been loaded separately
 * via `loadUserCapabilities` and cached in `locals.capabilities`.
 */
export interface CapabilityUser {
	isSystemAdmin: boolean;
	capabilities: Set<Capability>;
}

/**
 * Builds a CapabilityUser from a SessionUser + pre-loaded capabilities set.
 * The capabilities Set is typically stored in `locals.capabilities` and loaded
 * once per request by the server hook.
 */
export function toCapabilityUser(user: SessionUser, capabilities: Set<Capability>): CapabilityUser {
	return { isSystemAdmin: user.isSystemAdmin, capabilities };
}

/**
 * Returns true if the user has the given capability.
 *
 * - System admins bypass all capability checks.
 * - Otherwise the user must have the capability in their effective set
 *   (union of all groups they belong to).
 * - When a resource context is provided, an additional resource-level
 *   permission check is performed for read/write/delete/admin actions.
 */
export function can(
	user: CapabilityUser | null,
	capability: Capability,
	resource?: ResourceContext
): boolean {
	if (!user) return false;
	if (user.isSystemAdmin) return true;

	if (!user.capabilities.has(capability)) return false;

	if (resource) {
		return canOnResource(capability, resource);
	}

	return true;
}

/**
 * Capability check for a `ServiceActor`-shaped principal (global, no resource
 * context) — the actor variant of {@link can}. System admins bypass; otherwise
 * the capability must be in the effective set. Used by API-key auth, where the
 * actor carries the owner's loaded capabilities.
 */
export function actorCan(
	actor: { isSystemAdmin: boolean; capabilities: ReadonlySet<Capability> },
	capability: Capability
): boolean {
	return actor.isSystemAdmin || actor.capabilities.has(capability);
}

/**
 * Throws if the user does not have the capability (or resource permission).
 */
export function assertCan(
	user: CapabilityUser | null,
	capability: Capability,
	resource?: ResourceContext
): void {
	if (!can(user, capability, resource)) {
		throw new Error(`Forbidden: capability "${capability}" required`);
	}
}

/**
 * Convenience: returns true if the user is a system admin.
 * Prefer `can()` with a specific capability over this — only use when you
 * genuinely need to know the admin status itself.
 */
export function isSystemAdmin(user: CapabilityUser | SessionUser | null): boolean {
	if (!user) return false;
	return user.isSystemAdmin;
}

// ── Internal helpers ────────────────────────────────────────────────────────

/**
 * Capabilities whose check is RESOURCE-LEVEL FREE — the capability alone is
 * authoritative; `effectivePermission` is informational only. Defined as a
 * Union-Type so `isResourceLevelFree` can narrow `Capability` to the
 * complementary `ResourceAwareCapability` set in `canOnResource`, which in
 * turn lets the switch below stay exhaustive (any future addition to
 * `Capability` triggers a TypeScript build error in `assertNever`).
 */
type ResourceFreeCapability =
	| 'collection.create'
	| 'template.update_any'
	| 'template.delete_any'
	| 'member.invite'
	| 'member.suspend'
	| 'member.manage_groups'
	| 'group.manage'
	| 'settings.team_edit'
	| 'settings.required_reading'
	| 'settings.gamification'
	| 'settings.maintenance'
	| 'settings.audit'
	| 'settings.backup'
	| 'settings.ai'
	| 'developer.api_key'
	| 'developer.webhook'
	| 'developer.mcp'
	| 'comment.delete_any'
	| 'publishing.manage'
	| 'ai.use';

const RESOURCE_LEVEL_FREE: ReadonlySet<ResourceFreeCapability> = new Set<ResourceFreeCapability>([
	'collection.create',
	'template.update_any',
	'template.delete_any',
	'member.invite',
	'member.suspend',
	'member.manage_groups',
	'group.manage',
	'settings.team_edit',
	'settings.required_reading',
	'settings.gamification',
	'settings.maintenance',
	'settings.audit',
	'settings.backup',
	'settings.ai',
	'developer.api_key',
	'developer.webhook',
	'developer.mcp',
	'comment.delete_any',
	'publishing.manage',
	'ai.use',
]);

function isResourceLevelFree(cap: Capability): cap is ResourceFreeCapability {
	return (RESOURCE_LEVEL_FREE as ReadonlySet<string>).has(cap);
}

function canOnResource(capability: Capability, resource: ResourceContext): boolean {
	const perm = resource.effectivePermission;

	// Resource owner can do everything except admin-level actions on own resource.
	// Edge case (intentional, see ADR 0003): owner with self-set read_only on
	// own resource still has write — they cannot lock themselves out via ACL.
	if (
		resource.isOwner &&
		capability !== 'collection.delete_any' &&
		capability !== 'tag.manage_permissions'
	) {
		return true;
	}

	// Resource-level-FREE capabilities: capability check alone is authoritative.
	if (isResourceLevelFree(capability)) {
		return true;
	}

	// From here `capability` narrows to ResourceAwareCapability — the
	// complementary union — so the switch below stays exhaustive.

	// No explicit permission entry on a resource-aware capability:
	// fail closed (was: fail open — F-02-013).
	if (!perm) return false;

	switch (capability) {
		case 'document.create':
		case 'tag.use':
		case 'tag.create':
		case 'template.create':
		// Sharing a collection externally is a write-level action on that
		// collection (the service enforces the same `write` level) — fail-closed.
		case 'collection.share':
			return perm === 'read_write' || perm === 'admin';

		// Sending a document to an endpoint needs only READ on the document
		// ("may see it" ⇒ may deliberately egress it); the `document.send`
		// capability is the real gate. Any (non-null) permission level satisfies it.
		case 'document.send':
			return perm === 'read_only' || perm === 'read_write' || perm === 'admin';

		case 'document.delete_any':
		case 'document.archive_any':
		case 'collection.delete_any':
		case 'tag.manage':
		case 'tag.manage_permissions':
		case 'collection.manage_permissions':
			return perm === 'admin';

		default:
			// Exhaustive: every Capability either matches a switch arm or is
			// in RESOURCE_LEVEL_FREE. New Capabilities trigger a TS build error.
			// Runtime fallback: fail closed.
			return assertNever(capability);
	}
}

/**
 * Compile-time exhaustiveness guard. If a new Capability is added without
 * being categorised (RESOURCE_LEVEL_FREE OR a switch arm), `capability` won't
 * narrow to `never` and TS errors. Runtime returns `false` to fail closed
 * even if the type-check were somehow bypassed.
 */
function assertNever(capability: never): false {
	void capability;
	return false;
}
