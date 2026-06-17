import { Mention } from '@tiptap/extension-mention';
import { PluginKey } from '@tiptap/pm/state';

export const mentionPluginKey = new PluginKey('orimoraMention');

export type MentionListItem = {
	id: string;
	label: string;
	sublabel?: string;
};

function positionMentionPopup(el: HTMLElement | null, rect: DOMRect | null | undefined) {
	if (!el || !rect) return;
	const MARGIN = 8;
	const vpHeight = window.innerHeight;
	const vpWidth = window.innerWidth;
	let top = rect.bottom + window.scrollY + MARGIN;
	let left = rect.left + window.scrollX;
	if (rect.bottom + 280 > vpHeight) {
		top = rect.top + window.scrollY - MARGIN - el.offsetHeight;
	}
	if (left + 280 > vpWidth) {
		left = vpWidth - 280 - MARGIN;
	}
	el.style.position = 'absolute';
	el.style.zIndex = 'var(--z-dropdown, 200)';
	el.style.top = `${top}px`;
	el.style.left = `${left}px`;
}

function createMentionList(
	items: MentionListItem[],
	onSelect: (item: MentionListItem) => void
): {
	el: HTMLElement;
	update: (list: MentionListItem[], idx: number) => void;
	destroy: () => void;
} {
	const el = document.createElement('div');
	el.className = 'slash-menu mention-menu';
	el.setAttribute('role', 'listbox');
	el.setAttribute('aria-label', 'Mentions');

	let current = items;
	let selectedIndex = 0;

	function render() {
		el.innerHTML = '';
		if (current.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'slash-menu__empty';
			empty.textContent = 'No matches';
			el.appendChild(empty);
			return;
		}
		current.forEach((item, i) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className =
				'slash-menu__item' + (i === selectedIndex ? ' slash-menu__item--active' : '');
			btn.setAttribute('role', 'option');
			btn.setAttribute('aria-selected', String(i === selectedIndex));

			const icon = document.createElement('span');
			icon.className = 'slash-menu__icon';
			icon.setAttribute('aria-hidden', 'true');
			icon.textContent = item.id.startsWith('doc:') ? '📄' : '👤';

			const text = document.createElement('span');
			text.className = 'slash-menu__text';
			const title = document.createElement('span');
			title.className = 'slash-menu__title';
			title.textContent = item.label;
			const desc = document.createElement('span');
			desc.className = 'slash-menu__desc';
			desc.textContent = item.sublabel ?? '';
			text.appendChild(title);
			text.appendChild(desc);

			btn.appendChild(icon);
			btn.appendChild(text);
			btn.addEventListener('mousedown', (e) => {
				e.preventDefault();
				onSelect(item);
			});
			el.appendChild(btn);
		});
	}

	render();

	return {
		el,
		update(list: MentionListItem[], idx: number) {
			current = list;
			selectedIndex = idx;
			render();
			const active = el.querySelector('.slash-menu__item--active') as HTMLElement | null;
			active?.scrollIntoView({ block: 'nearest' });
		},
		destroy() {
			el.remove();
		},
	};
}

/**
 * @-mentions: team members + documents (suggestions from `/api/suggest.mentions`).
 */
export function createMentionExtension() {
	return Mention.configure({
		HTMLAttributes: { class: 'editor-mention' },
		suggestion: {
			char: '@',
			pluginKey: mentionPluginKey,
			allowSpaces: true,
			items: async ({ query }): Promise<MentionListItem[]> => {
				try {
					const res = await fetch(`/api/suggest.mentions?q=${encodeURIComponent(query)}`);
					const j = (await res.json()) as {
						ok?: boolean;
						data?: { items: MentionListItem[] };
					};
					if (!j.ok || !j.data?.items) return [];
					return j.data.items;
				} catch {
					return [];
				}
			},
			render: () => {
				let popup: ReturnType<typeof createMentionList> | null = null;
				let selectedIndex = 0;
				let currentItems: MentionListItem[] = [];
				// The TipTap suggestion `command` closes over the trigger RANGE captured
				// when its props were created. That range grows as the user types after
				// `@` (onStart sees just `@`, each onUpdate sees `@Al`, `@Alic`, …). The
				// popup must always call the LATEST command, otherwise selecting an item
				// deletes only `@` and leaves the typed query behind — worse here than for
				// slash because `allowSpaces` lets the query span a multi-word doc title.
				// Refreshed in both onStart and onUpdate.
				let currentCommand: (item: MentionListItem) => void = () => {};

				const selected = () => currentItems[selectedIndex] ?? null;

				return {
					onStart: (props: {
						items: MentionListItem[];
						clientRect?: (() => DOMRect | null) | null;
						command: (item: MentionListItem) => void;
					}) => {
						currentItems = props.items;
						currentCommand = props.command;
						selectedIndex = 0;
						popup = createMentionList(currentItems, (item) => currentCommand(item));
						document.body.appendChild(popup.el);
						positionMentionPopup(popup.el, props.clientRect?.());
					},
					onUpdate: (props: {
						items: MentionListItem[];
						clientRect?: (() => DOMRect | null) | null;
						command: (item: MentionListItem) => void;
					}) => {
						currentItems = props.items;
						currentCommand = props.command;
						selectedIndex = Math.min(
							selectedIndex,
							Math.max(0, currentItems.length - 1)
						);
						popup?.update(currentItems, selectedIndex);
						positionMentionPopup(popup?.el ?? null, props.clientRect?.());
					},
					onKeyDown: ({ event }: { event: KeyboardEvent }) => {
						if (event.key === 'ArrowDown') {
							selectedIndex = (selectedIndex + 1) % Math.max(1, currentItems.length);
							popup?.update(currentItems, selectedIndex);
							return true;
						}
						if (event.key === 'ArrowUp') {
							selectedIndex =
								(selectedIndex - 1 + Math.max(1, currentItems.length)) %
								Math.max(1, currentItems.length);
							popup?.update(currentItems, selectedIndex);
							return true;
						}
						if (event.key === 'Enter' || event.key === 'Tab') {
							const it = selected();
							if (it) {
								const activeEl = popup?.el.querySelector(
									'.slash-menu__item--active'
								) as HTMLElement | null;
								activeEl?.dispatchEvent(
									new MouseEvent('mousedown', { bubbles: true })
								);
							}
							return true;
						}
						if (event.key === 'Escape') {
							popup?.destroy();
							popup = null;
							return true;
						}
						return false;
					},
					onExit: () => {
						popup?.destroy();
						popup = null;
					},
				};
			},
		},
	});
}
