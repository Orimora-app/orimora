import { toast } from '#lib/stores/toast.svelte.ts';
import * as m from '#lib/paraglide/messages.js';

interface ApiResponse<T = unknown> {
	ok: boolean;
	data?: T;
	error?: string;
	meta?: {
		badgesEarned?: Array<{ id: string; name: string; emoji: string; bonusPoints: number }>;
		pointsAwarded?: number;
		streakDays?: number;
	};
}

/**
 * POST to an API endpoint with JSON body.
 * Automatically shows gamification toasts (XP, badges).
 */
export async function apiPost<T = unknown>(url: string, body?: unknown): Promise<ApiResponse<T>> {
	const res = await fetch(url, {
		method: 'POST',
		headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
		body: body instanceof FormData ? body : JSON.stringify(body),
	});

	const json = (await res.json()) as ApiResponse<T>;

	showGamificationToasts(json);

	return json;
}

/**
 * POST and unwrap the response: throws on a network error, an `ok: false` body,
 * or a non-2xx status (message from the body's `error` when present), otherwise
 * returns the `data` payload. Use when the caller wants a try/catch flow (action
 * handlers); use {@link apiPost} when you want to inspect `ok` yourself.
 */
export async function apiPostOrThrow<T = unknown>(url: string, body?: unknown): Promise<T> {
	const res = await apiPost<T>(url, body);
	if (!res.ok) throw new Error(res.error ?? 'Request failed');
	return res.data as T;
}

/**
 * GET from an API endpoint.
 * Automatically shows gamification toasts (rare for GET, but supported).
 */
export async function apiGet<T = unknown>(url: string): Promise<ApiResponse<T>> {
	const res = await fetch(url);
	const json = (await res.json()) as ApiResponse<T>;
	showGamificationToasts(json);
	return json;
}

/**
 * Shows gamification toasts for XP earned and badges.
 * Can be used standalone for responses from raw fetch calls.
 * @param options.quiet When true, suppress the XP toast (for autosave etc.)
 */
export function showGamificationToasts(response: ApiResponse, options?: { quiet?: boolean }): void {
	const meta = response.meta;
	if (!meta) return;

	if (!options?.quiet && meta.pointsAwarded && meta.pointsAwarded > 0) {
		toast.info(m.gamification_xp_earned({ points: String(meta.pointsAwarded) }), 2500);
	}

	const badges = meta.badgesEarned;
	if (!badges?.length) return;

	for (const badge of badges) {
		const bonus = badge.bonusPoints > 0 ? ` (+${badge.bonusPoints} XP)` : '';
		toast.success(
			`${badge.emoji} ${m.gamification_badge_earned({ name: badge.name, bonus })}`,
			5000
		);
	}
}

/** @deprecated Use {@link showGamificationToasts} instead. */
export const showBadgeToasts = showGamificationToasts;
