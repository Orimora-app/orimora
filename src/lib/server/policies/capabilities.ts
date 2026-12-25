/**
 * Central, code-level capability registry.
 *
 * Capabilities are immutable string constants defined here.
 * They are stored in the `group_capabilities` table (one row per group/capability pair).
 * Each capability corresponds to a permission to perform a specific action.
 * A user's effective capabilities are the union of all capabilities assigned
 * to the groups the user belongs to.
 *
 * Adding a new capability here requires updating SYSTEM_GROUP_CAPABILITIES so
 * that the bootstrap can assign it to the correct system groups automatically.
 */
export const CAPABILITIES = [
	// ── Documents ──────────────────────────────────────────────────────────
	/** Create new documents in any accessible collection. */
	'document.create',
	/** Delete any document in the team (not just own). */
	'document.delete_any',
	/** Archive / unarchive any document in the team. */
	'document.archive_any',
	/**
	 * Send a document to a configured push endpoint ("Senden an", Mechanik B):
	 * manual send + auto-on-publish opt-in. Resource-aware — also requires `read`
	 * on the document (sending egresses its content). Admins + Editors by default;
	 * endpoint *management* is gated separately by `publishing.manage`.
	 */
	'document.send',

	// ── Collections ────────────────────────────────────────────────────────
	/** Create new collections. */
	'collection.create',
	/** Delete any collection. */
	'collection.delete_any',
	/** Manage collection-level permissions (add/remove user or group ACLs). */
	'collection.manage_permissions',
	/**
	 * Share a collection's published documents to an external service (folder
	 * share): mints a read-only, published-only key scoped to the folder.
	 * Admin-only by default (external data egress, like `publishing.manage`).
	 * Resource-aware — also requires `write` on the collection.
	 */
	'collection.share',

	// ── Tags ───────────────────────────────────────────────────────────────
	/** Create new tags for the team. */
	'tag.create',
	/** Assign or remove tags on documents (subject to per-tag ACL when set). */
	'tag.use',
	/** Rename or recolor any tag. */
	'tag.manage',
	/** Manage per-tag ACL entries. */
	'tag.manage_permissions',

	// ── Templates ──────────────────────────────────────────────────────────
	/** Create new templates. */
	'template.create',
	/** Update any template (not just own). */
	'template.update_any',
	/** Delete any template. */
	'template.delete_any',

	// ── Members ────────────────────────────────────────────────────────────
	/** Invite new members to the team. */
	'member.invite',
	/** Suspend or reactivate members. */
	'member.suspend',
	/** Add/remove members from groups. */
	'member.manage_groups',

	// ── Groups ─────────────────────────────────────────────────────────────
	/** Create, update, delete groups and manage their capabilities. */
	'group.manage',

	// ── Settings ───────────────────────────────────────────────────────────
	/** Edit team-wide settings (name, logo, domains). */
	'settings.team_edit',
	/** Manage required-reading documents. */
	'settings.required_reading',
	/** Configure gamification (enable/disable, manage badges). */
	'settings.gamification',
	/** Set the team's maintenance horizon (when a document counts as overdue). */
	'settings.maintenance',
	/** View the audit log. */
	'settings.audit',
	/** Trigger and restore backups. */
	'settings.backup',
	/** Configure team-wide LLM/AI settings. */
	'settings.ai',

	// ── Developer ──────────────────────────────────────────────────────────
	/** Create and manage personal API keys. */
	'developer.api_key',
	/**
	 * Create and manage webhooks. A3-M-22: this is a TRUSTED-EGRESS manage
	 * capability — a webhook subscriber receives every team document's title +
	 * excerpt, INCLUDING restricted-collection content the webhook creator may not
	 * be able to read in the UI. That egress is accepted by design and is the
	 * reason webhook management is gated to this capability (Admins only — Editors
	 * exclude `developer.*`). Do not widen the default grant without revisiting M-22.
	 */
	'developer.webhook',
	/** Enable/configure the MCP HTTP endpoint. */
	'developer.mcp',

	// ── Comments ───────────────────────────────────────────────────────────
	/** Delete any comment (not just own). */
	'comment.delete_any',

	// ── Publishing ─────────────────────────────────────────────────────────
	/**
	 * Manage outbound publishing: create/configure folder git-mirror connections
	 * and "Senden an" push endpoints (external content delivery). Resource-free —
	 * the per-resource write check happens in the folder/document services.
	 */
	'publishing.manage',

	// ── AI ─────────────────────────────────────────────────────────────────
	/**
	 * Use AI features (chat, image generation, smart actions). Cost-control
	 * gate: admins can revoke this from any group to take roles offline
	 * for AI without disabling team-wide AI configuration. F-08-005.
	 */
	'ai.use',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * Default capability sets for the four built-in system groups.
 * The bootstrap ensures these are always present (additive, never removes).
 */
export const SYSTEM_GROUP_CAPABILITIES: Record<string, ReadonlyArray<Capability>> = {
	Admins: CAPABILITIES,

	Editors: CAPABILITIES.filter(
		(c) =>
			!c.startsWith('settings.') &&
			!c.startsWith('developer.') &&
			// Configuring outbound publishing (git-mirror / push endpoints) is data
			// egress → admin-only (`publishing.manage` stays out of Editors).
			c !== 'publishing.manage' &&
			// Sharing a folder externally is data egress → admin-only, like manage.
			c !== 'collection.share' &&
			c !== 'member.suspend' &&
			c !== 'group.manage'
	),

	Members: [
		'document.create',
		'collection.create',
		'tag.create',
		'tag.use',
		'template.create',
		'ai.use',
	],

	Viewers: [],
} as const;

/** Names of system groups in creation order. */
export const SYSTEM_GROUP_NAMES = ['Admins', 'Editors', 'Members', 'Viewers'] as const;
export type SystemGroupName = (typeof SYSTEM_GROUP_NAMES)[number];
