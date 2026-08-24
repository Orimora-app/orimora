import { Node, mergeAttributes } from '@tiptap/core';

export type CalloutType = 'info' | 'warning' | 'danger' | 'success' | 'note';

/**
 * The same list as a value — the Markdown normaliser needs it to recognise
 * `> [!type]` markers. Keeping one source avoids a silently un-parsed callout
 * when a sixth type is added.
 */
export const CALLOUT_TYPE_NAMES: readonly CalloutType[] = [
	'info',
	'warning',
	'danger',
	'success',
	'note',
];

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		callout: {
			setCallout: (type?: CalloutType) => ReturnType;
			toggleCallout: (type?: CalloutType) => ReturnType;
			unsetCallout: () => ReturnType;
		};
	}
}

const CALLOUT_ICONS: Record<CalloutType, string> = {
	info: 'ℹ️',
	warning: '⚠️',
	danger: '🚫',
	success: '✅',
	note: '📝',
};

export const Callout = Node.create({
	name: 'callout',
	group: 'block',
	content: 'block+',
	defining: true,
	isolating: false,

	addAttributes() {
		return {
			type: {
				default: 'info' as CalloutType,
				parseHTML: (el) => (el.getAttribute('data-callout-type') as CalloutType) ?? 'info',
				renderHTML: (attrs) => ({ 'data-callout-type': attrs.type }),
			},
		};
	},

	parseHTML() {
		return [{ tag: 'div[data-callout-type]' }];
	},

	renderHTML({ HTMLAttributes }) {
		const type = (HTMLAttributes['data-callout-type'] as CalloutType) ?? 'info';
		return [
			'div',
			mergeAttributes(HTMLAttributes, { class: `callout callout--${type}` }),
			['span', { class: 'callout__icon', contenteditable: 'false' }, CALLOUT_ICONS[type]],
			['div', { class: 'callout__content' }, 0],
		];
	},

	addCommands() {
		return {
			setCallout:
				(type: CalloutType = 'info') =>
				({ commands }) =>
					commands.wrapIn(this.name, { type }),

			toggleCallout:
				(type: CalloutType = 'info') =>
				({ commands }) =>
					commands.toggleWrap(this.name, { type }),

			unsetCallout:
				() =>
				({ commands }) =>
					commands.lift(this.name),
		};
	},

	addKeyboardShortcuts() {
		return {
			// Backspace at start of callout content → unwrap
			Backspace: () => {
				const { state } = this.editor;
				const { selection } = state;
				if (!selection.empty || selection.$anchor.pos !== selection.$anchor.start())
					return false;
				return this.editor.commands.unsetCallout();
			},
		};
	},
});
