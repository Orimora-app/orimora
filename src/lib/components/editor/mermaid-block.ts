import { Node, mergeAttributes } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import DOMPurify from 'dompurify';
import * as m from '#lib/paraglide/messages.js';
import { openDiagramFullscreen } from './mermaid-fullscreen';
import { currentMermaidThemeVariables, currentThemeKey, onThemeChange } from './mermaid-theme';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		mermaidBlock: {
			insertMermaidBlock: (source?: string) => ReturnType;
		};
	}
}

export const DEFAULT_MERMAID_SOURCE = `flowchart LR
  A[Start] --> B[End]`;

let mermaidApi: typeof import('mermaid').default | null = null;
let mermaidRenderSeq = 0;
let initializedThemeKey: string | null = null;

async function getMermaid() {
	if (!mermaidApi) {
		const mod = await import('mermaid');
		mermaidApi = mod.default;
	}
	// UX-D: (re)initialize whenever brightness/palette changed — variables are
	// read from the CSS tokens so diagrams follow the app theme.
	const themeKey = currentThemeKey();
	if (initializedThemeKey !== themeKey) {
		mermaidApi.initialize({
			startOnLoad: false,
			// 'strict' uses an iframe-sandbox in Mermaid v11 which breaks rendering
			// in CSP-restricted contexts. 'antiscript' strips onclick/href-js handlers
			// while keeping the same DOM-based approach as v10. DOMPurify on the output
			// provides additional XSS protection making 'strict' redundant.
			securityLevel: 'antiscript',
			theme: 'base',
			themeVariables: currentMermaidThemeVariables(),
			// Mermaid 12 lays out with ELK by default, which rearranges existing
			// diagrams. dagre keeps them where their authors put them; the `neo`
			// look (the v12 default) only restyles the shapes.
			layout: 'dagre',
		});
		initializedThemeKey = themeKey;
	}
	return mermaidApi;
}

/** ProseMirror view may not exist yet while NodeViews are being created, or after destroy. */
function editorContentEditable(editor: Editor): boolean {
	if (editor.isDestroyed) return false;
	try {
		return editor.view.dom.getAttribute('contenteditable') === 'true';
	} catch {
		return editor.isEditable;
	}
}

export const MermaidBlock = Node.create({
	name: 'mermaidBlock',
	group: 'block',
	atom: true,
	draggable: true,
	selectable: true,

	addAttributes() {
		return {
			source: {
				default: DEFAULT_MERMAID_SOURCE,
				renderHTML: (attrs) => ({
					'data-mermaid-source': attrs.source as string,
				}),
			},
		};
	},

	parseHTML() {
		return [
			{
				tag: 'div[data-mermaid-block]',
				getAttrs: (el) => {
					if (typeof el === 'string') return false;
					const html = el as HTMLElement;
					const fromData = html.getAttribute('data-mermaid-source');
					const pre = html.querySelector('pre');
					const source = fromData ?? pre?.textContent ?? DEFAULT_MERMAID_SOURCE;
					return { source };
				},
			},
		];
	},

	renderHTML({ node, HTMLAttributes }) {
		const source = (node.attrs.source as string) ?? DEFAULT_MERMAID_SOURCE;
		return [
			'div',
			mergeAttributes(HTMLAttributes, {
				'data-mermaid-block': '',
				class: 'mermaid-block-static',
			}),
			['pre', { class: 'mermaid-block-static__src' }, source],
		];
	},

	addNodeView() {
		return ({ node, editor, getPos }) => {
			const wrap = document.createElement('div');
			wrap.className = 'mermaid-block';
			wrap.setAttribute('data-mermaid-block', '');
			wrap.contentEditable = 'false';

			const sourceEl = document.createElement('textarea');
			sourceEl.className = 'mermaid-block__source';
			sourceEl.spellcheck = false;
			sourceEl.setAttribute('aria-label', 'Mermaid diagram source');

			const preview = document.createElement('div');
			preview.className = 'mermaid-block__preview';

			// Complex diagrams are unreadable at column width, so every block gets
			// a way out — including in read-only mode, where it matters most.
			const expand = document.createElement('button');
			expand.type = 'button';
			expand.className = 'mermaid-block__expand';
			expand.textContent = '⤢';
			expand.title = m.diagram_fullscreen_open();
			expand.setAttribute('aria-label', m.diagram_fullscreen_open());
			// Stays hidden until a diagram actually rendered.
			expand.hidden = true;

			function openFullscreen() {
				const svg = preview.querySelector('svg');
				// Nothing to show while the diagram is broken or still rendering.
				if (svg) openDiagramFullscreen(svg);
			}
			expand.addEventListener('click', openFullscreen);
			preview.addEventListener('dblclick', openFullscreen);

			wrap.appendChild(sourceEl);
			wrap.appendChild(preview);
			wrap.appendChild(expand);

			let debounceTimer: ReturnType<typeof setTimeout> | null = null;
			let renderGeneration = 0;

			function pushAttrs(source: string) {
				const pos = getPos();
				if (typeof pos !== 'number' || editor.isDestroyed) return;
				try {
					const { state, dispatch } = editor.view;
					const current = state.doc.nodeAt(pos);
					if (!current || current.type.name !== 'mermaidBlock') return;
					dispatch(state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, source }));
				} catch {
					return;
				}
			}

			async function runRender(text: string) {
				const gen = ++renderGeneration;
				preview.replaceChildren();
				const err = document.createElement('div');
				err.className = 'mermaid-block__error';
				try {
					const mermaid = await getMermaid();
					if (gen !== renderGeneration) return;
					const id = `mb-${++mermaidRenderSeq}`;
					const { svg } = await mermaid.render(id, text);
					if (gen !== renderGeneration) return;
					const clean = DOMPurify.sanitize(svg, {
						USE_PROFILES: { svg: true },
						ADD_TAGS: ['foreignObject'],
					});
					preview.innerHTML = clean;
					syncExpandVisibility();
					// F-07-007: bindFunctions is intentionally omitted. It would run
					// mermaid-generated callbacks on the DOM after sanitisation,
					// potentially re-injecting content that bypassed DOMPurify.
					// Diagram interactivity (click handlers on chart nodes) is a
					// non-critical feature; the security boundary is more important.
				} catch (e) {
					if (gen !== renderGeneration) return;
					// Show only the first line — Mermaid appends version info on subsequent lines
					const raw = e instanceof Error ? e.message : 'Invalid diagram';
					err.textContent = raw.split('\n')[0] ?? 'Invalid diagram';
					preview.appendChild(err);
					syncExpandVisibility();
				}
			}

			function syncEditableUI() {
				const ed = editorContentEditable(editor);
				sourceEl.style.display = ed ? 'block' : 'none';
				wrap.classList.toggle('mermaid-block--readonly', !ed);
			}

			function syncExpandVisibility() {
				expand.hidden = preview.querySelector('svg') === null;
			}

			function setSourceFromNode(n: typeof node) {
				const text = (n.attrs.source as string) ?? DEFAULT_MERMAID_SOURCE;
				if (sourceEl.value !== text) sourceEl.value = text;
			}

			setSourceFromNode(node);
			syncEditableUI();
			void runRender(sourceEl.value);

			const onEditorUpdate = () => {
				syncEditableUI();
			};
			editor.on('update', onEditorUpdate);

			// UX-D: re-render on theme/palette switches so existing diagrams
			// recolor without a reload (getMermaid re-inits per theme key).
			const offThemeChange = onThemeChange(() => void runRender(sourceEl.value));

			sourceEl.addEventListener('input', () => {
				const v = sourceEl.value;
				pushAttrs(v);
				if (debounceTimer) clearTimeout(debounceTimer);
				debounceTimer = setTimeout(() => void runRender(v), 400);
			});

			return {
				dom: wrap,
				update: (updated) => {
					if (updated.type.name !== 'mermaidBlock') return false;
					setSourceFromNode(updated);
					void runRender(sourceEl.value);
					return true;
				},
				destroy: () => {
					editor.off('update', onEditorUpdate);
					offThemeChange();
					if (debounceTimer) clearTimeout(debounceTimer);
					// Invalidate in-flight renders so they stop writing into the
					// detached preview element (critic NIEDRIG-3).
					renderGeneration += 1;
				},
				ignoreMutation: () => true,
				stopEvent: (event) => {
					const t = event.target;
					if (!t || !(t instanceof globalThis.Node)) return false;
					if (sourceEl.contains(t)) return true;
					if (preview.contains(t)) return true;
					if (expand.contains(t) || t === expand) return true;
					return false;
				},
			};
		};
	},

	addCommands() {
		return {
			insertMermaidBlock:
				(source?: string) =>
				({ commands }) => {
					const text =
						(source?.trim() || DEFAULT_MERMAID_SOURCE).trim() || DEFAULT_MERMAID_SOURCE;
					return commands.insertContent({
						type: this.name,
						attrs: { source: text },
					});
				},
		};
	},
});
