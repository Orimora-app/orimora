import { and, eq, inArray, isNull } from 'drizzle-orm';
import { attachments, collections, sessions, teams, users } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { teamRepository } from '#lib/server/repositories/teamRepository.ts';
import { getStorage, storageKeyFromUrl } from '#lib/server/services/storage/index.ts';
import { logger } from '#lib/server/logger.ts';
import { ValidationError } from '#lib/server/errors.ts';
import { isAllowedTeamHorizon } from '#lib/maintenance-state.ts';
export interface UpdateTeamInput {
	name?: string;
	allowedDomains?: string | null;
	/** Set to `null` or empty string (via caller) to clear. */
	defaultCollectionId?: string | null;
}

/** Whether the collection exists in the team and is neither trashed nor archived. */
export async function isActiveCollectionInTeam(
	db: Db,
	collectionId: string,
	teamId: string
): Promise<boolean> {
	const [row] = await db
		.select({ id: collections.id })
		.from(collections)
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.limit(1);
	return Boolean(row);
}

/**
 * Returns team details by ID.
 */
export interface TeamPreferences {
	defaultDocWidth?: 'normal' | 'wide';
	defaultLanguage?: string;
	brandColor?: string | null;
	logoUrl?: string | null;
	/**
	 * How many recent document "versions" (collaborative-history snapshots) to
	 * retain per document. Bounds both the fine-grained delta history and the
	 * snapshot storage (older ones are compacted away; checkpoints always survive).
	 * Maps to `keepIntervals` in the history compaction.
	 */
	historyVersionsKept?: number;
}

/** Default retained history versions when a team has not configured one. */
export const DEFAULT_HISTORY_VERSIONS_KEPT = 50;
/** Allowed bounds for the team-configurable history retention. */
export const MIN_HISTORY_VERSIONS_KEPT = 5;
export const MAX_HISTORY_VERSIONS_KEPT = 500;

export function getTeamPreferences(raw: unknown): TeamPreferences {
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		return raw as TeamPreferences;
	}
	return {};
}

/** Resolves a team's effective history retention (clamped to the allowed bounds). */
export function getHistoryVersionsKept(prefs: TeamPreferences): number {
	const n = prefs.historyVersionsKept ?? DEFAULT_HISTORY_VERSIONS_KEPT;
	return Math.min(MAX_HISTORY_VERSIONS_KEPT, Math.max(MIN_HISTORY_VERSIONS_KEPT, Math.trunc(n)));
}

/** Loads a team's effective history retention in one query (for the compaction path). */
export async function getTeamHistoryVersionsKept(db: Db, teamId: string): Promise<number> {
	const [row] = await db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return getHistoryVersionsKept(getTeamPreferences(row?.preferences));
}

/**
 * Loads a team's name + email branding (brand color, logo URL) in one query.
 * Shared by every transactional-email send site (invites, reminders, …) so the
 * team's branding is applied consistently — F-20-007 fixed the invite emails,
 * which previously passed neither. `teamName` falls back to "the team" to match
 * the prior inline behaviour at the call sites.
 */
export async function getTeamEmailBranding(
	db: Db,
	teamId: string
): Promise<{ teamName: string; brandColor: string | null; logoUrl: string | null }> {
	const [row] = await db
		.select({ name: teams.name, preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	const prefs = getTeamPreferences(row?.preferences);
	return {
		teamName: row?.name ?? 'the team',
		brandColor: prefs.brandColor ?? null,
		logoUrl: prefs.logoUrl ?? null,
	};
}

export async function getTeam(db: Db, teamId: string) {
	const [team] = await db
		.select({
			id: teams.id,
			name: teams.name,
			slug: teams.slug,
			allowedDomains: teams.allowedDomains,
			defaultCollectionId: teams.defaultCollectionId,
			mcpEnabled: teams.mcpEnabled,
			enforceMfa: teams.enforceMfa,
			preferences: teams.preferences,
			createdAt: teams.createdAt,
		})
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return team ?? null;
}

/** Checks whether MCP HTTP endpoint is enabled for a team. */
export async function isMcpEnabled(db: Db, teamId: string): Promise<boolean> {
	const [row] = await db
		.select({ mcpEnabled: teams.mcpEnabled })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return row?.mcpEnabled ?? false;
}

/** Toggles the MCP HTTP endpoint setting for a team. */
export async function setMcpEnabled(db: Db, teamId: string, enabled: boolean): Promise<void> {
	await teamRepository.update(db, teamId, { mcpEnabled: enabled });
}

/**
 * Returns the team's brain-collection pointers used by the MCP convenience
 * tools `quick_capture` and `journal_append`. Both fields are nullable —
 * `null` means the corresponding tool is disabled and must be enabled by
 * configuring a target collection in Settings → Developers → MCP.
 */
export async function getBrainCollections(
	db: Db,
	teamId: string
): Promise<{ inboxCollectionId: string | null; journalCollectionId: string | null }> {
	const [row] = await db
		.select({
			inboxCollectionId: teams.inboxCollectionId,
			journalCollectionId: teams.journalCollectionId,
		})
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return {
		inboxCollectionId: row?.inboxCollectionId ?? null,
		journalCollectionId: row?.journalCollectionId ?? null,
	};
}

/**
 * Sets one or both brain-collection pointers. Pass `null` to clear a slot.
 * Caller is responsible for verifying admin rights and that the IDs belong
 * to the same team — `setBrainCollections` performs an `isActiveCollectionInTeam`
 * check before writing and silently keeps the existing value on mismatch
 * (returns the persisted state for echo back).
 */
export async function setBrainCollections(
	db: Db,
	teamId: string,
	input: { inboxCollectionId?: string | null; journalCollectionId?: string | null }
): Promise<{ inboxCollectionId: string | null; journalCollectionId: string | null }> {
	const patch: {
		inboxCollectionId?: string | null;
		journalCollectionId?: string | null;
		updatedAt: Date;
	} = { updatedAt: new Date() };

	if (input.inboxCollectionId !== undefined) {
		if (input.inboxCollectionId === null || input.inboxCollectionId === '') {
			patch.inboxCollectionId = null;
		} else {
			const ok = await isActiveCollectionInTeam(db, input.inboxCollectionId, teamId);
			if (ok) patch.inboxCollectionId = input.inboxCollectionId;
		}
	}

	if (input.journalCollectionId !== undefined) {
		if (input.journalCollectionId === null || input.journalCollectionId === '') {
			patch.journalCollectionId = null;
		} else {
			const ok = await isActiveCollectionInTeam(db, input.journalCollectionId, teamId);
			if (ok) patch.journalCollectionId = input.journalCollectionId;
		}
	}

	const hasChange = 'inboxCollectionId' in patch || 'journalCollectionId' in patch;
	if (hasChange) {
		await teamRepository.update(db, teamId, patch);
	}

	return getBrainCollections(db, teamId);
}

/**
 * Updates mutable team settings. Caller must verify admin rights.
 */
export async function updateTeam(db: Db, teamId: string, input: UpdateTeamInput) {
	const patch: {
		name?: string;
		allowedDomains?: string | null;
		defaultCollectionId?: string | null;
		updatedAt: Date;
	} = { updatedAt: new Date() };
	if (input.name !== undefined) patch.name = input.name;
	if (input.allowedDomains !== undefined) patch.allowedDomains = input.allowedDomains;

	if (input.defaultCollectionId !== undefined) {
		const raw = input.defaultCollectionId;
		if (raw === null || raw === '') {
			patch.defaultCollectionId = null;
		} else {
			const ok = await isActiveCollectionInTeam(db, raw, teamId);
			if (!ok) return null;
			patch.defaultCollectionId = raw;
		}
	}

	const [updated] = await teamRepository.update(db, teamId, patch).returning({
		id: teams.id,
		name: teams.name,
		slug: teams.slug,
		allowedDomains: teams.allowedDomains,
		defaultCollectionId: teams.defaultCollectionId,
	});
	return updated ?? null;
}

export interface UpdateTeamPreferencesInput {
	defaultDocWidth?: 'normal' | 'wide';
	defaultLanguage?: string;
	brandColor?: string | null;
	historyVersionsKept?: number;
}

/**
 * Toggles team-wide MFA enforcement. Caller verifies `settings.team_edit` and
 * step-up. Keeps the `teams` write out of the route handler.
 */
export async function setTeamMfaEnforcement(
	db: Db,
	teamId: string,
	enforceMfa: boolean
): Promise<void> {
	await teamRepository.update(db, teamId, { enforceMfa });
}

/**
 * Merges a partial preferences patch into the team's stored preferences JSON and
 * persists it. Returns the updated preferences, or `null` if the team does not
 * exist. Caller verifies `settings.team_edit`. Keeps the read-merge-write in the
 * service so routes never touch the `teams` table directly (routes/CLAUDE.md).
 */
export async function updateTeamPreferences(
	db: Db,
	teamId: string,
	input: UpdateTeamPreferencesInput
): Promise<Record<string, unknown> | null> {
	const [row] = await db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	if (!row) return null;

	const base =
		row.preferences && typeof row.preferences === 'object' && !Array.isArray(row.preferences)
			? (row.preferences as Record<string, unknown>)
			: {};
	const next = { ...base, ...input };

	const [updated] = await teamRepository
		.update(db, teamId, { preferences: next })
		.returning({ preferences: teams.preferences });
	return (updated?.preferences as Record<string, unknown> | undefined) ?? next;
}

/**
 * Permanently deletes a team and all its data (cascades via DB foreign keys).
 * Also clears teamId on all member accounts so they are not stranded.
 * Only call after verifying the requesting user is admin of the team.
 *
 * Runs in a single transaction (D-3): detaching members, revoking their
 * sessions and dropping the team row must succeed or fail together — a partial
 * failure used to leave members detached from a team that still existed.
 *
 * Sessions are user-scoped, so the team-level FK cascade does NOT touch them.
 * We delete every member's sessions (D-6) so nobody keeps a live cookie that
 * still points at the just-deleted (and now NULL) team — otherwise an
 * authenticated request could run against a phantom workspace until the
 * session naturally expires.
 *
 * Storage cleanup: the team-level FK cascade drops the attachment rows, which
 * would otherwise leave their files unreachable — the orphan-attachment purge
 * keys off `documentId IS NULL` rows that no longer exist after the cascade, and
 * the storage-reconcile sweep only runs on S3. So we collect every team-scoped
 * storage key (attachment files + the team logo) inside the transaction and
 * delete the files best-effort AFTER it commits — never before, so a rolled-back
 * deletion can't destroy files for a team that still exists.
 */
export async function deleteTeam(db: Db, teamId: string): Promise<boolean> {
	const { deleted, storageKeys } = await db.transaction(async (tx) => {
		const members = await tx
			.select({ id: users.id })
			.from(users)
			.where(eq(users.teamId, teamId));
		const memberIds = members.map((m) => m.id);

		// Revoke every member's sessions before detaching them (D-6).
		if (memberIds.length > 0) {
			await tx.delete(sessions).where(inArray(sessions.userId, memberIds));
		}

		// Collect storage keys the cascade is about to orphan, while the rows still
		// exist. Member avatars are user-scoped and survive the detach, so they are
		// intentionally NOT swept here.
		const atts = await tx
			.select({ url: attachments.url })
			.from(attachments)
			.where(eq(attachments.teamId, teamId));
		const [teamRow] = await tx
			.select({ preferences: teams.preferences })
			.from(teams)
			.where(eq(teams.id, teamId))
			.limit(1);
		const storageKeys = atts.filter((a) => a.url).map((a) => storageKeyFromUrl(a.url));
		const logoUrl = getTeamPreferences(teamRow?.preferences).logoUrl;
		if (logoUrl) storageKeys.push(storageKeyFromUrl(logoUrl));

		// Detach users so they can potentially create/join a new workspace.
		await userRepository.detachAllFromTeam(tx, teamId);

		const result = await teamRepository.deleteById(tx, teamId).returning({ id: teams.id });

		return { deleted: result.length > 0, storageKeys };
	});

	// Best-effort, post-commit: a failed unlink leaves a single orphan file but
	// must not fail the (already committed) team deletion.
	if (deleted && storageKeys.length > 0) {
		const storage = getStorage();
		for (const key of storageKeys) {
			try {
				await storage.delete(key);
			} catch (err) {
				logger.error('Failed to delete team storage object during team deletion', {
					teamId,
					error: err,
				});
			}
		}
	}

	return deleted;
}

/** The team's maintenance horizon in days; `null` for a team that does not exist. */
export async function getTeamMaintenanceHorizon(db: Db, teamId: string): Promise<number | null> {
	const [row] = await db
		.select({ days: teams.maintenanceHorizonDays })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return row?.days ?? null;
}

/**
 * Sets the team's maintenance horizon: the time after which a verification
 * counts as outdated (design `audit/2026-12-24-pflegezyklus-kaizen-design.md`,
 * decision E2). Caller verifies `settings.maintenance`. Returns the value
 * before and after for the audit entry; `null` for a team that does not exist.
 */
export async function setTeamMaintenanceHorizon(
	db: Db,
	teamId: string,
	days: number
): Promise<{ previousDays: number; days: number } | null> {
	if (!isAllowedTeamHorizon(days)) {
		throw new ValidationError('Maintenance horizon is outside the allowed range');
	}
	const previousDays = await getTeamMaintenanceHorizon(db, teamId);
	if (previousDays === null) return null;
	await teamRepository.update(db, teamId, { maintenanceHorizonDays: days });
	return { previousDays, days };
}
