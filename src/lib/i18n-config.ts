/**
 * Central i18n configuration — single source of truth for supported locales.
 *
 * When adding a new language:
 * 1. Add the locale code + label here
 * 2. Create messages/<code>.json (copy en.json as template)
 * 3. Add the code to project.inlang/settings.json → "locales"
 * 4. Run: npx @inlang/paraglide-js compile
 */

export const SUPPORTED_LOCALES = ['en', 'de'] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: AppLocale = 'en';

/** Cookie name used by Paraglide middleware and all login/settings flows. */
export const LOCALE_COOKIE_NAME = 'PARAGLIDE_LOCALE';

/** Shared cookie options for the locale cookie (non-httpOnly so client JS can read it). */
export const LOCALE_COOKIE_OPTIONS = {
	path: '/',
	maxAge: 60 * 60 * 24 * 400,
	httpOnly: false,
	sameSite: 'lax' as const,
};

/** Native-language labels for the locale picker UI. */
export const LOCALE_LABELS: Record<AppLocale, string> = {
	en: 'English',
	de: 'Deutsch',
};

/** Tuple array for use in <select> dropdowns: [code, label] */
export const LOCALE_OPTIONS: [AppLocale, string][] = SUPPORTED_LOCALES.map((code) => [
	code,
	LOCALE_LABELS[code],
]);

/** Type guard to check if a string is a valid AppLocale. */
export function isValidLocale(value: unknown): value is AppLocale {
	return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}
