/**
 * Shared scaffold for the imperative inline-AI popups (slash command + selection
 * rewrite). Both render the same floating dialog chrome (header, status row) and
 * share the exact same lifecycle (escape / outside-click / close + abort).
 *
 * The popups still own what genuinely differs: positioning, their body content
 * (textarea vs. chips), and the submit/insert behaviour. `createInlinePopup`
 * returns the building blocks so the caller controls child order — keeping the
 * markup byte-for-byte while removing the duplicated lifecycle.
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

export interface InlinePopupOptions {
	/** Extra class on the popup root (e.g. `'ai-inline-popup--selection'`). */
	className?: string;
	/** Accessible dialog name + header title text. */
	label: string;
	/** Close-button `aria-label`. */
	closeLabel: string;
	top: number;
	left: number;
	width: number;
	/** Called right before teardown — abort any in-flight request here. */
	onClose?: () => void;
	/** An outside-click closes only when this returns true (e.g. empty & idle). */
	canCloseOnOutsideClick: () => boolean;
}

export interface InlinePopup {
	/** Positioned root. Append the body between `header` and `statusRow`. */
	readonly popup: HTMLDivElement;
	/** Pre-built header (sparkle + title + close button). */
	readonly header: HTMLDivElement;
	/** Pre-built status row (spinner / error message). */
	readonly statusRow: HTMLDivElement;
	/** Show/clear the status line. Empty text hides it. */
	setStatus(text: string, isError?: boolean): void;
	/** Tear down: abort (via `onClose`), remove the node + document listeners. */
	close(): void;
	/** Append to `document.body` and (after a tick) wire escape + outside-click. */
	mount(): void;
}

/**
 * Builds the shared popup chrome + lifecycle. The deferred listener attach (one
 * tick) mirrors the original behaviour so the opening click/keystroke doesn't
 * immediately close the popup.
 */
export function createInlinePopup(opts: InlinePopupOptions): InlinePopup {
	const popup = el(
		'div',
		opts.className ? `ai-inline-popup ${opts.className}` : 'ai-inline-popup'
	);
	popup.setAttribute('role', 'dialog');
	popup.setAttribute('aria-label', opts.label);
	popup.setAttribute('aria-modal', 'true');
	popup.style.top = `${opts.top}px`;
	popup.style.left = `${opts.left}px`;
	popup.style.width = `${opts.width}px`;

	const header = el('div', 'ai-inline-popup__header');
	const sparkle = el('span', undefined, '✨');
	sparkle.setAttribute('aria-hidden', 'true');
	const title = el('span', undefined, opts.label);
	const closeBtn = el('button', 'ai-inline-popup__close', '✕');
	closeBtn.type = 'button';
	closeBtn.setAttribute('aria-label', opts.closeLabel);
	header.append(sparkle, title, closeBtn);

	const statusRow = el('div', 'ai-inline-popup__status');
	statusRow.dataset.visible = 'false';
	const statusText = el('span');
	statusRow.appendChild(statusText);

	let closed = false;

	function close() {
		if (closed) return;
		closed = true;
		opts.onClose?.();
		popup.remove();
		document.removeEventListener('mousedown', handleOutsideClick, true);
		document.removeEventListener('keydown', handleEscape);
	}

	function setStatus(text: string, isError = false) {
		statusText.textContent = text;
		statusRow.dataset.visible = text ? 'true' : 'false';
		statusRow.dataset.error = isError ? 'true' : 'false';
	}

	// Document-level Escape so it works no matter which child has focus.
	function handleEscape(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (!popup.contains(e.target as Node | null) && document.activeElement !== document.body) {
			return;
		}
		e.stopPropagation();
		close();
	}

	function handleOutsideClick(e: MouseEvent) {
		if (popup.contains(e.target as Node)) return;
		if (!opts.canCloseOnOutsideClick()) return;
		close();
	}

	closeBtn.onclick = close;

	function mount() {
		document.body.appendChild(popup);
		setTimeout(() => {
			document.addEventListener('mousedown', handleOutsideClick, true);
			document.addEventListener('keydown', handleEscape);
		}, 100);
	}

	return { popup, header, statusRow, setStatus, close, mount };
}
