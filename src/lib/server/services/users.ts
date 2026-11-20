import { eq, and, asc, ne, inArray, isNull, count } from 'drizzle-orm';
import { DomainError } from '../errors';
import {
	users,
	groups,
	groupMemberships,
	apiKeys,
	oauthAccessTokens,
	oauthRefreshTokens,
	mfaTotp,
	mfaBackupCodes,
	webauthnCredentials,
	webPushSubscriptions,
	notifications,
	documentViews,
} from '$lib/server/db/schema';
import { z } from 'zod';
import { FONT_PRESETS } from '$lib/types/typography';
import { PALETTES } from '$lib/types/theme-palette';
import { SYSTEM_GROUP_NAMES, type SystemGroupName } from '$lib/server/policies/capabilities';
import { deleteAllSessionsForUser } from '$lib/server/auth/session';
import { terminateUserCollabConnections } from '$lib/server/collaboration/connection-registry';
import { countTeamAdmins } from './groups';
import { assertNotProtectedOwner } from './member-protection';
import { userRepository } from '../repositories/userRepository';
import { apiKeyRepository } from '../repositories/apiKeyRepository';
import { notificationRepository } from '../repositories/notificationRepository';

import type { DbOrTx as Db } from '$lib/server/db';

/**
 * A3-M-10: thrown when suspending/deactivating a user would leave the team with
 * zero administrators (tenant lockout).
 */
export class LastAdminError extends DomainError {
	constructor() {
		super('Cannot suspend the last administrator of the team.');
	}
}

/**
 * A3-M-10: would removing `userId` (suspend/deactivate) leave the team without
 * any administrator? An admin is a holder of the `settings.team_edit` capability
 * (via any group) OR the `isSystemAdmin` recovery flag — `countTeamAdmins` only
 * counts the former, so the system-admin recovery user must be checked too
 * (otherwise a team whose sole admin holds only the flag would be un-suspendable
 * across the board).
 */
export async function teamWouldLoseLastAdmin(
	db: Db,
	teamId: string,
	userId: string
): Promise<boolean> {
	const capAdmins = await countTeamAdmins(db, teamId, { excludeUserId: userId });
	if (capAdmins >= 1) return false;
	const [row] = await db
		.select({ n: count() })
		.from(users)
		.where(and(eq(users.teamId, teamId), eq(users.isSystemAdmin, true), ne(users.id, userId)));
	return (row?.n ?? 0) < 1;
}
/**
 * Field set used by single-user lookups (findUser, settings pages,
 * admin-context callers). Includes `email` because every caller of
 * this set is already in a cap-gated context (settings pages check
 * `settings.team_edit` or `member.*` caps at the load layer).
 */
const safeFields = {
	id: users.id,
	name: users.name,
	email: users.email,
	role: users.role,
	isSystemAdmin: users.isSystemAdmin,
	teamId: users.teamId,
	timezone: users.timezone,
	locale: users.locale,
	createdAt: users.createdAt,
	lastActiveAt: users.lastActiveAt,
};

/**
 * Field set returned by the team-wide list when the caller does NOT
 * have an admin/member-management capability (F-03-034). Strips
 * `email` (PII / DSGVO) and `lastActiveAt` (presence signal). All
 * remaining fields are either UI-needed (`name`, `avatarUrl`) or
 * harmless team metadata.
 *
 * The `role` and `isSystemAdmin` flags stay so the @-mention UI can
 * render the small "Admin" badge — both are already inferable from
 * actions and capabilities, so no extra leak.
 */
const publicListFields = {
	id: users.id,
	name: users.name,
	role: users.role,
	isSystemAdmin: users.isSystemAdmin,
	teamId: users.teamId,
	timezone: users.timezone,
	locale: users.locale,
	createdAt: users.createdAt,
};

/**
 * Lists all users in a team.
 *
 * `options.includeEmail` MUST only be set true when the caller has
 * already verified the actor holds a member-management or admin
 * capability (`settings.team_edit`, `member.*`, `group.manage`,
 * `collection.manage_permissions`, `tag.manage_permissions`). The
 * `/api/users.list` route performs that check; server-side admin
 * loads (settings/members, settings/groups) are
 * cap-gated at the load layer and pass `true` directly.
 *
 * The default `false` is the safe default: any forgotten caller
 * (now or future) silently falls back to the redacted shape.
 *
 * Function overloads preserve precise row typing at the call site:
 * `includeEmail: true` returns the full `safeFields` shape (incl.
 * `email`, `lastActiveAt`), the default returns the redacted
 * `publicListFields` shape — so consumers reading `member.email`
 * either compile fine (admin paths) or get a fast TS error (any
 * Svelte component that wrongly assumes admin context).
 */
export type TeamUserPublicRow = {
	id: string;
	name: string;
	role: 'admin' | 'member' | 'viewer' | null;
	isSystemAdmin: boolean;
	teamId: string | null;
	timezone: string;
	locale: string;
	createdAt: Date;
	/**
	 * ADR 0004 / F-03-018 — the user's *current* system-group membership
	 * (`Admins`/`Editors`/`Members`/`Viewers`), derived live from
	 * `group_memberships`. The legacy `role` column above is on its way
	 * out and is no longer written on role-change (see
	 * `updateUserSystemGroup`); UIs MUST prefer `systemGroup` for the
	 * authoritative badge. `null` indicates the user holds no system
	 * group at all (legacy data anomaly — bootstrap should have caught
	 * this, see `bootstrapSystemGroups`).
	 */
	systemGroup: SystemGroupName | null;
};
export type TeamUserAdminRow = TeamUserPublicRow & {
	email: string;
	lastActiveAt: Date | null;
};

/**
 * Resolves the highest-priority system-group membership per user for
 * the given team. A single user *should* only ever sit in one system
 * group post-F-03-018, but legacy data may have multiple — we pick by
 * the fixed precedence Admins > Editors > Members > Viewers so the
 * derived label is deterministic and matches the spirit of the
 * legacy `role` column it replaces.
 */
async function getSystemGroupMap(
	db: Db,
	teamId: string,
	userIds: string[]
): Promise<Map<string, SystemGroupName>> {
	if (userIds.length === 0) return new Map();
	const rows = await db
		.select({ userId: groupMemberships.userId, name: groups.name })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.where(
			and(
				eq(groups.teamId, teamId),
				eq(groups.isSystem, true),
				inArray(groups.name, SYSTEM_GROUP_NAMES as unknown as string[]),
				inArray(groupMemberships.userId, userIds)
			)
		);

	const priority: Record<SystemGroupName, number> = {
		Admins: 0,
		Editors: 1,
		Members: 2,
		Viewers: 3,
	};
	const out = new Map<string, SystemGroupName>();
	for (const row of rows) {
		const name = row.name as SystemGroupName;
		const existing = out.get(row.userId);
		if (!existing || priority[name] < priority[existing]) {
			out.set(row.userId, name);
		}
	}
	return out;
}

export async function listTeamUsers(
	db: Db,
	teamId: string,
	options: { includeEmail: true }
): Promise<TeamUserAdminRow[]>;
export async function listTeamUsers(
	db: Db,
	teamId: string,
	options?: { includeEmail?: false }
): Promise<TeamUserPublicRow[]>;
export async function listTeamUsers(
	db: Db,
	teamId: string,
	options: { includeEmail?: boolean } = {}
): Promise<TeamUserPublicRow[] | TeamUserAdminRow[]> {
	const baseRows = options.includeEmail
		? ((await db
				.select(safeFields)
				.from(users)
				.where(eq(users.teamId, teamId))
				.orderBy(asc(users.name))) as Omit<TeamUserAdminRow, 'systemGroup'>[])
		: ((await db
				.select(publicListFields)
				.from(users)
				.where(eq(users.teamId, teamId))
				.orderBy(asc(users.name))) as Omit<TeamUserPublicRow, 'systemGroup'>[]);

	const systemGroupMap = await getSystemGroupMap(
		db,
		teamId,
		baseRows.map((r) => r.id)
	);

	return baseRows.map((r) => ({
		...r,
		systemGroup: systemGroupMap.get(r.id) ?? null,
	})) as TeamUserPublicRow[] | TeamUserAdminRow[];
}

/**
 * User IDs in a team, excluding one user (e.g. the actor) — for team-wide notifications.
 */
export async function listTeamUserIdsExcluding(
	db: Db,
	teamId: string,
	excludeUserId: string
): Promise<string[]> {
	const rows = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.teamId, teamId), ne(users.id, excludeUserId)));
	return rows.map((r) => r.id);
}

/**
 * Returns a single user by id, scoped to the team.
 */
export async function findUser(db: Db, userId: string, teamId: string) {
	const [user] = await db
		.select(safeFields)
		.from(users)
		.where(and(eq(users.id, userId), eq(users.teamId, teamId)))
		.limit(1);
	return user ?? null;
}

export interface UpdateUserInput {
	name?: string;
	timezone?: string;
	locale?: string;
}

/**
 * Updates a user's own profile fields.
 * Roles can only be updated by admins (enforced at API layer).
 */
export async function updateUser(db: Db, userId: string, teamId: string, input: UpdateUserInput) {
	const [updated] = await userRepository
		.update(db, { id: userId, teamId }, { ...input })
		.returning(safeFields);
	return updated ?? null;
}

/**
 * F-03-018 / ADR 0004 — `updateUserRole` was removed in this sprint.
 * Use {@link import('./groups').updateUserSystemGroup} instead, which
 * pivots `group_memberships` transactionally and preserves
 * `users.isSystemAdmin` + custom-group memberships. The deprecated
 * `users.role` column is no longer in the post-creation write path.
 */

const TYPE_SCALES = [1.125, 1.2, 1.25, 1.333, 1.414] as const;

/**
 * Strict whitelist of user-editable preference keys. Exported so route
 * handlers can validate at the API edge (Defense-in-Depth) and surface
 * clean 400-validation errors instead of the generic 422 the service
 * returns when the merge is rejected. Adding a key here is the SINGLE
 * source-of-truth for "users may set this" — the service layer reuses
 * the same schema, so the two cannot drift.
 */
export const preferencesPatchSchema = z
	.object({
		theme: z.enum(['light', 'dark', 'system']).optional(),
		/** Colour palette / tint axis (orthogonal to light/dark). Derived from the
		 * canonical PALETTES list so this whitelist can never drift from the UI. */
		palette: z.enum(PALETTES as unknown as [string, ...string[]]).optional(),
		/** Custom palette anchors (#rrggbb); shades are derived from these in CSS. */
		customBg: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional(),
		customText: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional(),
		/** TipTap Focus extension: outline on the active block in the document editor */
		editorBlockFocusHighlight: z.boolean().optional(),
		/**
		 * Where to render the NestedDocuments block on a document page.
		 *  - 'top'    → grid above the editor (Overview-style)
		 *  - 'bottom' → list below the editor (footer-style)
		 * Default behaviour is decided in `getNestedDocsPosition`.
		 */
		nestedDocsPosition: z.enum(['top', 'bottom']).optional(),
		/** "Senden an": suppress the per-send confirmation modal once opted out. */
		sendToSkipConfirm: z.boolean().optional(),
		/**
		 * One-time welcome overlay on /home for freshly invited members. Set to
		 * `true` by the invite-accept flow, cleared by the client on dismiss.
		 */
		showWelcome: z.boolean().optional(),
		/** Home page setup list: `true` once the user hid it. */
		gettingStartedDismissed: z.boolean().optional(),
		/** `true` once the user picked a starter structure or chose to start empty. */
		structureChosen: z.boolean().optional(),
		/** `true` once the user finished or skipped the product tour. */
		tourSeen: z.boolean().optional(),
		/**
		 * Document side-panel: which tab is open on load (null = closed). Only
		 * honoured on desktop; narrow viewports open the panel as a transient drawer.
		 */
		docPanelTab: z
			.enum(['toc', 'history', 'backlinks', 'comments', 'ai'])
			.nullable()
			.optional(),
		/* ── Typography preferences ── */
		fontPreset: z.enum(FONT_PRESETS as unknown as [string, ...string[]]).optional(),
		fontSize: z.number().min(14).max(20).optional(),
		lineHeight: z.number().min(1.3).max(1.8).optional(),
		measure: z.number().min(50).max(85).optional(),
		letterSpacing: z.number().min(-0.02).max(0.05).optional(),
		typeScale: z
			.number()
			.refine((v) => (TYPE_SCALES as readonly number[]).includes(v))
			.optional(),
	})
	.strict();

/**
 * Merges allowed keys into `users.preferences` for the current user.
 */
export async function mergeUserPreferences(db: Db, userId: string, teamId: string, patch: unknown) {
	const parsed = preferencesPatchSchema.safeParse(patch);
	if (!parsed.success) return null;

	const [row] = await db
		.select({ preferences: users.preferences })
		.from(users)
		.where(and(eq(users.id, userId), eq(users.teamId, teamId)))
		.limit(1);
	if (!row) return null;

	const base =
		row.preferences && typeof row.preferences === 'object' && !Array.isArray(row.preferences)
			? (row.preferences as Record<string, unknown>)
			: {};
	const next = { ...base, ...parsed.data };

	const [updated] = await userRepository
		.update(db, { id: userId, teamId }, { preferences: next })
		.returning({ preferences: users.preferences });

	return updated ?? null;
}

/**
 * Suspends a user (sets suspendedAt). Prevents login via session validation.
 */
/**
 * A3-M-13: revoke every active credential a user holds — sessions, API keys,
 * and OAuth access/refresh tokens — in one shot. Shared by suspension (the
 * proactive kill-switch) and account deletion so no credential surface is
 * forgotten. The caller passes a transaction for atomicity.
 */
export async function revokeUserCredentials(tx: Db, userId: string): Promise<void> {
	const now = new Date();
	await deleteAllSessionsForUser(tx, userId);
	await apiKeyRepository.updateWhere(
		tx,
		and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)),
		{
			revokedAt: now,
		}
	);
	await tx
		.update(oauthAccessTokens)
		.set({ revokedAt: now })
		.where(and(eq(oauthAccessTokens.userId, userId), isNull(oauthAccessTokens.revokedAt)));
	await tx
		.update(oauthRefreshTokens)
		.set({ revokedAt: now })
		.where(and(eq(oauthRefreshTokens.userId, userId), isNull(oauthRefreshTokens.revokedAt)));
}

export async function suspendUser(
	db: Db,
	targetUserId: string,
	teamId: string,
	suspendedById: string
) {
	const result = await db.transaction(async (tx) => {
		// OWN-2: the protected owner can never be suspended by anyone (this path
		// also covers SCIM deprovisioning, which routes through suspendUser).
		await assertNotProtectedOwner(tx, teamId, targetUserId);
		// A3-M-10: refuse to suspend the last admin — would lock the tenant out.
		if (await teamWouldLoseLastAdmin(tx, teamId, targetUserId)) throw new LastAdminError();

		const [updated] = await userRepository
			.update(tx, { id: targetUserId, teamId }, { suspendedAt: new Date(), suspendedById })
			.returning(safeFields);
		if (!updated) return null;
		// A3-M-13: proactive kill-switch — revoke every credential immediately
		// instead of waiting for each surface's per-request suspendedAt check.
		await revokeUserCredentials(tx, targetUserId);
		return updated;
	});
	// A3-M-12: after the suspension COMMITS, force-close any live collab sockets
	// the user already had open (the per-connect gate only blocks NEW sockets).
	// In-memory side-effect — must run post-commit, never inside the tx.
	if (result) terminateUserCollabConnections(targetUserId);
	return result;
}

/**
 * Removes suspension from a user.
 */
export async function unsuspendUser(db: Db, targetUserId: string, teamId: string) {
	const [updated] = await userRepository
		.update(db, { id: targetUserId, teamId }, { suspendedAt: null, suspendedById: null })
		.returning(safeFields);
	return updated ?? null;
}

/**
 * Soft-deletes a user account: anonymizes name and email, clears team.
 * Content remains attributed to "Deleted User".
 */
export async function deleteUserAccount(db: Db, userId: string, teamId: string) {
	const hash = userId.slice(0, 8);
	const deleted = await db.transaction(async (tx) => {
		// A3-H-7/H-17: erasure was anonymise-only and left every credential and
		// PII child row intact. Anonymise the users row AND null its PII columns…
		const [updated] = await userRepository
			.update(
				tx,
				{ id: userId, teamId },
				{
					name: 'Deleted User',
					email: `deleted+${hash}@orimora.local`,
					teamId: null,
					suspendedAt: new Date(),
					pendingEmail: null,
					emailChangeNewToken: null,
					emailChangeNewConfirmedAt: null,
					emailChangeOldToken: null,
					emailChangeOldConfirmedAt: null,
					emailChangeTokenExpiresAt: null,
					externalId: null,
					avatarUrl: null,
					avatarStorageObjectId: null,
					preferences: {},
					lastActiveAt: null,
				}
			)
			.returning({ id: users.id });
		if (!updated) return false;

		// …revoke all credentials (sessions + API keys + OAuth tokens)…
		await revokeUserCredentials(tx, userId);

		// …and hard-delete the remaining credential / PII child rows.
		await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
		await tx.delete(mfaTotp).where(eq(mfaTotp.userId, userId));
		await tx.delete(webauthnCredentials).where(eq(webauthnCredentials.userId, userId));
		await tx.delete(webPushSubscriptions).where(eq(webPushSubscriptions.userId, userId));
		await notificationRepository.deleteWhere(tx, eq(notifications.userId, userId));
		await tx.delete(documentViews).where(eq(documentViews.userId, userId));

		return true;
	});
	// A3-M-12: terminate any live collab sockets the (now-erased) user still had
	// open. Post-commit, in-memory.
	if (deleted) terminateUserCollabConnections(userId);
	return deleted;
}

/** Positive answers never change back, so one query per process is enough. */
let knownToHaveUsers = false;

/**
 * Whether any account exists on this instance (across teams). Used before
 * sign-in to tell a fresh instance from one in use; it reveals nothing about
 * a particular address.
 */
export async function hasAnyUser(db: Db): Promise<boolean> {
	if (knownToHaveUsers) return true;
	const rows = await db.select({ id: users.id }).from(users).limit(1);
	knownToHaveUsers = rows.length > 0;
	return knownToHaveUsers;
}
