/**
 * Shared DOM helper for the imperative inline-AI popups (slash command +
 * selection rewrite). Both build their popup with the same element factory.
 *
 * Note: the popups still own their own lifecycle (positioning, escape/
 * outside-click, submit). Extracting a full `createInlineAiPopup` shell is a
 * separate, manually-verified change (see audit/2026-06-20-doc-panels-p5-review
 * N3) — this only deduplicates the genuinely identical element factory.
 */

/** Tiny element factory keeping the DOM-building code readable. */
export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}
