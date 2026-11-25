import { logger } from '#lib/logger.ts';

/**
 * Copies text to the system clipboard.
 * Uses the Clipboard API when available; falls back to execCommand for non-secure contexts.
 *
 * @returns true if copy succeeded
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
	if (!text) return false;

	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// fall through to legacy path
	}

	try {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.left = '-9999px';
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand('copy');
		document.body.removeChild(ta);
		return ok;
	} catch {
		return false;
	}
}

/**
 * Copies rich content (text/html + text/plain) to the clipboard via
 * ClipboardItem; falls back to plain-text copy where unsupported.
 */
export async function copyRichToClipboard(html: string, text: string): Promise<boolean> {
	try {
		if (
			typeof navigator !== 'undefined' &&
			navigator.clipboard?.write &&
			typeof ClipboardItem !== 'undefined'
		) {
			await navigator.clipboard.write([
				new ClipboardItem({
					'text/html': new Blob([html], { type: 'text/html' }),
					'text/plain': new Blob([text], { type: 'text/plain' }),
				}),
			]);
			return true;
		}
	} catch {
		// fall through to plain text
	}
	return copyTextToClipboard(text);
}

/**
 * Reads the clipboard (HTML preferred, plain text fallback) via the async
 * Clipboard API. Returns null when the API is unavailable or permission is
 * denied (callers show a "use Ctrl+V" hint), and {} when access worked but
 * the clipboard holds nothing usable (distinct message). Must only be called
 * from a user gesture (menu click); never in the background. The catch logs
 * only the DOMException name — never clipboard content.
 */
export async function readClipboardContent(): Promise<{ html?: string; text?: string } | null> {
	if (typeof navigator === 'undefined' || !navigator.clipboard) return null;
	try {
		if (navigator.clipboard.read) {
			const items = await navigator.clipboard.read();
			for (const item of items) {
				if (item.types.includes('text/html')) {
					const html = await (await item.getType('text/html')).text();
					if (html) return { html };
				}
			}
			for (const item of items) {
				if (item.types.includes('text/plain')) {
					const text = await (await item.getType('text/plain')).text();
					if (text) return { text };
				}
			}
			return {};
		}
		if (navigator.clipboard.readText) {
			const text = await navigator.clipboard.readText();
			return text ? { text } : {};
		}
	} catch (err) {
		// Permission denied / unsupported. Chromium reports an empty clipboard
		// as a DataError DOMException — that is "empty", not "unavailable".
		if (err instanceof DOMException && err.name === 'DataError') return {};
		logger.debug('[clipboard] read unavailable', {
			name: err instanceof DOMException ? err.name : 'unknown',
		});
	}
	return null;
}
