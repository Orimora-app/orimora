import { redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { LayoutServerLoad } from './$types';
import { teams } from '#lib/server/db/schema/index.ts';
import { countUnread } from '#lib/server/services/notifications.ts';
import { canViewMaintenanceOverview } from '#lib/server/services/maintenance-overview.ts';
import { listCollections } from '#lib/server/services/collections.ts';
import { getUserGroupIds } from '#lib/server/services/groups.ts';
import {
	listSidebarDocuments,
	type SidebarDocument,
} from '#lib/server/services/document-queries.ts';
import { listVisibleTags, listAllCollectionTagsForTeam } from '#lib/server/services/tags.ts';
import { listStars } from '#lib/server/services/stars.ts';
import { listPins } from '#lib/server/services/pins.ts';
import { getUserXP } from '#lib/server/gamification/gamification-engine.ts';
import { calculateStreak } from '#lib/server/gamification/gamification-config.ts';
import { getUserBadges } from '#lib/server/gamification/gamification-queries.ts';
import { getTeamGamificationEnabled } from '#lib/server/gamification/gamification-admin.ts';
import { listTemplatesForTeam } from '#lib/server/services/templates.ts';
import { getTeamPreferences } from '#lib/server/services/teams.ts';
import { isSmtpConfigured } from '#lib/server/config.ts';
import {
	getUserStorageStatus,
	getTeamStorageStatus,
	formatBytes,
} from '#lib/server/services/storage-quota.ts';
type RawDoc = SidebarDocument;

interface DocNode extends RawDoc {
	children: DocNode[];
}

/**
 * Converts a flat list of documents into a tree structure.
 * Documents without a parent become roots; all others are nested under their parent.
 * The input is already filtered to one collection — the caller groups by collectionId first.
 */
function buildDocumentTree(docs: RawDoc[]): DocNode[] {
	const map = new Map<string, DocNode>();
	const roots: DocNode[] = [];

	for (const doc of docs) {
		map.set(doc.id, { ...doc, children: [] });
	}

	for (const node of map.values()) {
		if (!node.parentDocumentId) {
			roots.push(node);
		} else {
			const parent = map.get(node.parentDocumentId);
			if (parent) {
				parent.children.push(node);
			} else {
				// Parent not in this collection (edge-case), treat as root
				roots.push(node);
			}
		}
	}

	// Sort each level by sortOrder, then createdAt
	const sortNodes = (nodes: DocNode[]) => {
		nodes.sort(
			(a, b) =>
				(a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
				a.createdAt.getTime() - b.createdAt.getTime()
		);
		nodes.forEach((n) => sortNodes(n.children));
	};
	sortNodes(roots);

	return roots;
}

export const load: LayoutServerLoad = async ({ locals, url, depends }) => {
	if (!locals.user) {
		redirect(303, `/login?next=${encodeURIComponent(url.pathname)}`);
	}

	if (!locals.user.teamId && url.pathname !== '/onboarding') {
		redirect(303, '/onboarding');
	}

	// Team-enforced MFA (hard gate) is enforced request-level in hooks.server.ts
	// (mfaEnforcementHandle) so it also covers /api routes and form actions, not
	// just this page load. See audit-2026-06-01 F1.

	// Mark as dependency so `invalidate('app:collections')` triggers a reload
	depends('app:collections');
	depends('app:user');
	// Separate key for notification count: invalidate('app:notifications') refreshes
	// the bell badge (e.g. after marking notifications as read) without needing
	// to call invalidate('app:collections').
	depends('app:notifications');

	if (!locals.user.teamId) {
		return {
			user: locals.user,
			smtpConfigured: isSmtpConfigured(),
			collections: [],
			tags: [] as Array<{
				id: string;
				name: string;
				color: string | null;
				teamId: string;
				createdAt: Date;
				documentCount: number;
				favorite: boolean;
			}>,
			stars: [],
			pins: [],
			xp: 0,
			earnedBadges: [],
			gamificationActive: false,
			newDocumentCollectionId: null as string | null,
			documentTemplates: [] as Awaited<ReturnType<typeof listTemplatesForTeam>>,
		};
	}

	const db = locals.db;
	const teamId = locals.user.teamId;
	const userId = locals.user.id;
	const isSystemAdmin = locals.user.isSystemAdmin ?? false;
	const userOptedOut = locals.user.gamificationOptOut ?? false;

	// gamificationActive = team has it enabled AND user hasn't opted out
	const teamGamificationEnabled = await getTeamGamificationEnabled(db, teamId);
	const gamificationActive = teamGamificationEnabled && !userOptedOut;

	const tagFavorites = (() => {
		const prefs = locals.user.preferences;
		if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) {
			const favs = (prefs as Record<string, unknown>).tagFavorites;
			return Array.isArray(favs)
				? (favs as string[]).filter((id) => typeof id === 'string')
				: [];
		}
		return [];
	})();

	const userGroupIds = isSystemAdmin ? [] : await getUserGroupIds(db, userId, teamId);

	const [
		rawCollections,
		rawTags,
		stars,
		pins,
		xp,
		earnedBadges,
		streak,
		unreadNotifications,
		teamRow,
		documentTemplates,
		allSidebarDocs,
		allCollectionTags,
		userStorageStatus,
		teamStorageStatus,
	] = await Promise.all([
		listCollections(db, teamId, { userId, groupIds: userGroupIds, isSystemAdmin }),
		// F-03-033: ACL-filtered list — restricted tag names never leak
		// to users without an ACL grant. `tag.manage_permissions` holders
		// + system admins fall back to the full list inside the service.
		listVisibleTags(db, {
			userId,
			teamId,
			isSystemAdmin,
			capabilities: locals.capabilities ?? new Set(),
		}),
		listStars(db, userId, teamId),
		listPins(db, userId, teamId),
		gamificationActive ? getUserXP(db, userId, teamId) : Promise.resolve(0),
		gamificationActive ? getUserBadges(db, userId) : Promise.resolve([]),
		gamificationActive ? calculateStreak(db, userId, teamId) : Promise.resolve(0),
		countUnread(db, userId, teamId),
		db
			.select({
				defaultCollectionId: teams.defaultCollectionId,
				preferences: teams.preferences,
			})
			.from(teams)
			.where(eq(teams.id, teamId))
			.limit(1)
			.then((rows) => rows[0] ?? null),
		listTemplatesForTeam(db, teamId),
		// Single bulk query for all sidebar docs — replaces N per-collection queries
		listSidebarDocuments(db, { userId, teamId, isSystemAdmin }),
		// Single bulk query for all collection tags — replaces N per-collection queries
		listAllCollectionTagsForTeam(db, teamId),
		// F-03-021: lightweight quota snapshot for sidebar badge + profile page.
		// Two simple indexed SUM queries; acceptable overhead per page-load.
		getUserStorageStatus(db, userId),
		getTeamStorageStatus(db, teamId),
	]);

	const teamPrefs = getTeamPreferences(teamRow?.preferences);
	const configuredDefault = teamRow?.defaultCollectionId ?? null;
	const newDocumentCollectionId =
		configuredDefault && rawCollections.some((c) => c.id === configuredDefault)
			? configuredDefault
			: (rawCollections[0]?.id ?? null);

	// Group docs by collectionId in memory — O(n) over all team docs, no per-collection queries
	const docsByCollection = new Map<string, RawDoc[]>();
	for (const doc of allSidebarDocs) {
		const key = doc.collectionId ?? '';
		const bucket = docsByCollection.get(key);
		if (bucket) {
			bucket.push(doc);
		} else {
			docsByCollection.set(key, [doc]);
		}
	}

	// Group collection tags by collectionId in memory
	const tagsByCollection = new Map<
		string,
		Array<{ id: string; name: string; color: string | null }>
	>();
	for (const row of allCollectionTags) {
		const bucket = tagsByCollection.get(row.collectionId);
		if (bucket) {
			bucket.push({ id: row.id, name: row.name, color: row.color });
		} else {
			tagsByCollection.set(row.collectionId, [
				{ id: row.id, name: row.name, color: row.color },
			]);
		}
	}

	const collectionsWithDocs = rawCollections.map((col) => ({
		...col,
		documents: buildDocumentTree(docsByCollection.get(col.id) ?? []),
		tags: tagsByCollection.get(col.id) ?? [],
	}));

	const tags = rawTags.map((t) => ({ ...t, favorite: tagFavorites.includes(t.id) }));

	return {
		user: locals.user,
		/**
		 * EC-4: single source for gating email-dependent UI (email change, invites,
		 * magic-link). Every (app) page inherits this — no per-page recompute.
		 */
		smtpConfigured: isSmtpConfigured(),
		/** Whether the current user can manage collection access (write capability). */
		canManageCollectionAccess: isSystemAdmin || userGroupIds.length > 0,
		collections: collectionsWithDocs,
		tags,
		stars,
		pins,
		xp,
		earnedBadges,
		streak,
		gamificationActive,
		unreadNotifications,
		newDocumentCollectionId,
		documentTemplates,
		teamBranding: {
			brandColor: teamPrefs.brandColor ?? null,
			logoUrl: teamPrefs.logoUrl ?? null,
		},
		/** Serialized capability strings for client-side visibility checks (canClient helper). */
		capabilities: Array.from(locals.capabilities),
		/** May open the maintenance overview: sets the rules, or manages a collection. */
		canViewMaintenance: await canViewMaintenanceOverview(db, {
			userId,
			teamId,
			isSystemAdmin,
			seesTeam: isSystemAdmin || locals.capabilities.has('settings.maintenance'),
		}),
		/** F-03-021: snapshot for sidebar badge + settings/profile display. */
		storageStatus: {
			user: {
				usedBytes: userStorageStatus.usedBytes,
				usedFormatted: formatBytes(userStorageStatus.usedBytes),
				softLimitBytes: userStorageStatus.softLimitBytes,
				softLimitFormatted: userStorageStatus.softLimitBytes
					? formatBytes(userStorageStatus.softLimitBytes)
					: null,
				percent: userStorageStatus.percent,
				state: userStorageStatus.state,
				noticeActive: userStorageStatus.noticeAcknowledged,
			},
			team: {
				usedBytes: teamStorageStatus.usedBytes,
				usedFormatted: formatBytes(teamStorageStatus.usedBytes),
				quotaBytes: teamStorageStatus.quotaBytes,
				quotaFormatted: formatBytes(teamStorageStatus.quotaBytes),
				percent: teamStorageStatus.percent,
				state: teamStorageStatus.state,
				isCustomQuota: teamStorageStatus.isCustomQuota,
			},
		},
	};
};
