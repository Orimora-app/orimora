import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import DOMPurify from 'isomorphic-dompurify';
import type { DbOrTx as Db } from '$lib/server/db';
import { teams } from '$lib/server/db/schema';
import { getStorage } from './storage';
import { getTeamPreferences } from './teams';
import { validateImageUpload, ImageUploadError } from './image-upload';
import { assertCanUpload, recordUpload, forgetUpload } from './storage-quota';

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_LOGO_MIME = new Set([
	'image/jpeg',
	'image/png',
	'image/webp',
	'image/gif',
	'image/svg+xml',
]);
const LOGO_EXT_TO_MIME: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.svg': 'image/svg+xml',
};

/**
 * Strips active/external content from an uploaded SVG before it is stored and
 * served as a team logo. This is the authoritative XSS filter for SVG logos
 * (F-03-010): scripts, event handlers, and the `href`/`xlink:href`/`formaction`
 * external-resource loopholes are all removed.
 */
function sanitizeSvg(raw: Buffer): Buffer {
	const clean = DOMPurify.sanitize(raw.toString('utf-8'), {
		USE_PROFILES: { svg: true, svgFilters: true },
		ADD_TAGS: [
			'svg',
			'use',
			'defs',
			'clipPath',
			'mask',
			'pattern',
			'linearGradient',
			'radialGradient',
			'stop',
		],
		FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
		FORBID_ATTR: [
			'onload',
			'onerror',
			'onclick',
			'onmouseover',
			'onfocus',
			'onblur',
			// External-resource loophole on `<use>` and `<image>`. Block BOTH
			// spellings: SVG 1.1 uses `xlink:href`, SVG 2 dropped the xlink
			// namespace and uses bare `href`. DOMPurify's default SVG profile
			// only catches the legacy spelling — F-03-010.
			//
			// Trade-off: this also blocks legitimate intra-document
			// `<use href="#id">` fragments. Acceptable because (a) blocking is
			// irreversible at this layer without a fragment-only allow-pass,
			// (b) corp-logo SVGs are a tiny minority and authors can pre-flatten,
			// (c) a logo that fetches `https://evil/logo.svg` at render time is an
			// active CSRF/phishing/data-exfil vector.
			'href',
			'xlink:href',
			// `formaction` on form children would override the form action at
			// submit time — same external-action class as `<use href>`.
			'formaction',
		],
		ALLOW_DATA_ATTR: false,
	});
	return Buffer.from(clean, 'utf-8');
}

export interface SetTeamLogoInput {
	db: Db;
	teamId: string;
	/** Acting admin — quota actor; the logo itself is not billed to them. */
	userId: string;
	bytes: Buffer;
	declaredMime?: string;
	originalName: string;
}

/** Storage key for a logo URL (`/logos/x` → `logos/x`). */
function keyFromLogoUrl(url: string): string {
	return url.replace(/^\//, '');
}

/**
 * Validates, sanitises (SVG), quota-checks, stores, and records a team logo,
 * replacing any existing one. Throws `ImageUploadError` (client-correctable) or
 * `QuotaExceededError` from `assertCanUpload`.
 *
 * Quota uses the PERSISTED byte count (after SVG sanitisation can strip bytes),
 * so `storage_objects.size_bytes` matches what actually lands in storage.
 * F-03-021: the logo is team-scoped (`ownerUserId: null`) — deliberately
 * uncoupled from the uploading admin's per-user quota.
 */
export async function setTeamLogo(input: SetTeamLogoInput): Promise<{ logoUrl: string }> {
	const { db, teamId, userId, bytes, declaredMime, originalName } = input;

	const { mimeType, ext } = await validateImageUpload(
		bytes,
		declaredMime,
		originalName,
		{
			maxBytes: MAX_LOGO_BYTES,
			allowedMime: ALLOWED_LOGO_MIME,
			extToMime: LOGO_EXT_TO_MIME,
			kind: 'Logo',
		},
		{ teamId, userId }
	);

	let buffer = bytes;
	if (mimeType === 'image/svg+xml') {
		buffer = sanitizeSvg(buffer);
		if (buffer.length === 0) {
			throw new ImageUploadError(400, 'SVG appears to contain only disallowed content');
		}
	}
	const persistedBytes = buffer.length;

	await assertCanUpload(db, { teamId, userId, incomingBytes: persistedBytes });

	const storage = getStorage();
	const filename = `${randomBytes(16).toString('hex')}${ext}`;
	const key = `logos/${filename}`;
	await storage.put(key, buffer, { contentType: mimeType });
	const newUrl = `/logos/${filename}`;

	const [currentTeam] = await db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);

	const prefs = getTeamPreferences(currentTeam?.preferences);
	if (prefs.logoUrl) {
		await storage.delete(keyFromLogoUrl(prefs.logoUrl));
		await forgetUpload(db, prefs.logoUrl);
	}

	const so = await recordUpload(db, {
		teamId,
		ownerUserId: null,
		kind: 'team_logo',
		urlPath: newUrl,
		sizeBytes: persistedBytes,
	});

	const nextPrefs = {
		...(currentTeam?.preferences as Record<string, unknown>),
		logoUrl: newUrl,
	};
	await db
		.update(teams)
		.set({ preferences: nextPrefs, logoStorageObjectId: so.id, updatedAt: new Date() })
		.where(eq(teams.id, teamId));

	return { logoUrl: newUrl };
}

/** Removes the team logo (file + quota slot + preference). Idempotent. */
export async function removeTeamLogo(db: Db, teamId: string): Promise<void> {
	const [currentTeam] = await db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);

	const prefs = getTeamPreferences(currentTeam?.preferences);
	if (prefs.logoUrl) {
		await getStorage().delete(keyFromLogoUrl(prefs.logoUrl));
		await forgetUpload(db, prefs.logoUrl);
	}

	const nextPrefs = {
		...(currentTeam?.preferences as Record<string, unknown>),
		logoUrl: null,
	};
	await db
		.update(teams)
		.set({ preferences: nextPrefs, logoStorageObjectId: null, updatedAt: new Date() })
		.where(eq(teams.id, teamId));
}
