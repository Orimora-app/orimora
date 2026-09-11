import * as m from '$lib/paraglide/messages.js';
import {
	initialViewport,
	zoomAround,
	zoomCentred,
	pan,
	pointerDistance,
	midpoint,
	toCssTransform,
	ZOOM_STEP,
	type Viewport,
} from './diagram-viewport';

/**
 * Fullscreen viewer for a rendered diagram.
 *
 * Complex Mermaid diagrams are unreadable in a column-width editor, and simply
 * making them bigger is not enough — a fifty-node flowchart needs zoom and pan
 * too. So this is a viewer, not just a large preview.
 *
 * A `<dialog>` rather than the Fullscreen API: it brings Escape, the backdrop
 * and the focus trap for free, behaves the same inside the editor and on a
 * phone, and does not need vendor-specific fallbacks.
 *
 * The SVG is *cloned* from the already-sanitised preview rather than re-rendered
 * or re-parsed from a string. That keeps the security boundary from
 * `mermaid-block.ts` (DOMPurify, no `bindFunctions`) intact and guarantees the
 * fullscreen view cannot drift from the block.
 */
export function openDiagramFullscreen(sourceSvg: SVGElement): void {
	const doc = sourceSvg.ownerDocument;
	const dialog = doc.createElement('dialog');
	dialog.className = 'diagram-fullscreen';
	dialog.setAttribute('aria-label', m.diagram_fullscreen_title());

	const stage = doc.createElement('div');
	stage.className = 'diagram-fullscreen__stage';

	const canvas = doc.createElement('div');
	canvas.className = 'diagram-fullscreen__canvas';
	const svg = sourceSvg.cloneNode(true) as SVGElement;
	// Mermaid pins a pixel width from the narrow editor column; drop it so the
	// diagram fills the stage and the viewBox drives the aspect ratio.
	svg.removeAttribute('width');
	svg.removeAttribute('height');
	svg.style.maxWidth = '100%';
	svg.style.maxHeight = '100%';
	canvas.appendChild(svg);
	stage.appendChild(canvas);

	let view: Viewport = initialViewport();
	const apply = () => {
		canvas.style.transform = toCssTransform(view);
	};
	const setView = (next: Viewport) => {
		view = next;
		apply();
	};

	const toolbar = buildToolbar(doc, {
		zoomIn: () => setView(zoomCentred(view, ZOOM_STEP)),
		zoomOut: () => setView(zoomCentred(view, 1 / ZOOM_STEP)),
		reset: () => setView(initialViewport()),
		close: () => dialog.close(),
	});

	const hint = doc.createElement('p');
	hint.className = 'diagram-fullscreen__hint';
	hint.textContent = m.diagram_fullscreen_hint();

	dialog.append(toolbar, stage, hint);
	doc.body.appendChild(dialog);

	/** Focal point relative to the stage centre, matching the transform origin. */
	const focalFrom = (clientX: number, clientY: number) => {
		const rect = stage.getBoundingClientRect();
		return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
	};

	stage.addEventListener(
		'wheel',
		(event: WheelEvent) => {
			event.preventDefault();
			const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
			setView(zoomAround(view, factor, focalFrom(event.clientX, event.clientY)));
		},
		{ passive: false }
	);

	// Pointer bookkeeping drives both drag-to-pan (one pointer) and pinch (two).
	const pointers = new Map<number, { x: number; y: number }>();
	let pinchDistance = 0;

	stage.addEventListener('pointerdown', (event: PointerEvent) => {
		stage.setPointerCapture(event.pointerId);
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()];
			if (a && b) pinchDistance = pointerDistance(a, b);
		}
		stage.classList.add('is-grabbing');
	});

	stage.addEventListener('pointermove', (event: PointerEvent) => {
		const previous = pointers.get(event.pointerId);
		if (!previous) return;
		const current = { x: event.clientX, y: event.clientY };
		pointers.set(event.pointerId, current);

		if (pointers.size >= 2) {
			const [a, b] = [...pointers.values()];
			if (!a || !b) return;
			const distance = pointerDistance(a, b);
			if (pinchDistance === 0 || distance === 0) {
				pinchDistance = distance;
				return;
			}
			const centre = midpoint(a, b);
			setView(zoomAround(view, distance / pinchDistance, focalFrom(centre.x, centre.y)));
			pinchDistance = distance;
			return;
		}

		setView(pan(view, current.x - previous.x, current.y - previous.y));
	});

	const endPointer = (event: PointerEvent) => {
		pointers.delete(event.pointerId);
		if (pointers.size < 2) pinchDistance = 0;
		if (pointers.size === 0) stage.classList.remove('is-grabbing');
	};
	stage.addEventListener('pointerup', endPointer);
	stage.addEventListener('pointercancel', endPointer);
	stage.addEventListener('dblclick', () => setView(initialViewport()));

	dialog.addEventListener('keydown', (event: KeyboardEvent) => {
		// Escape stays with the dialog's own handling.
		if (event.key === '+' || event.key === '=') setView(zoomCentred(view, ZOOM_STEP));
		else if (event.key === '-') setView(zoomCentred(view, 1 / ZOOM_STEP));
		else if (event.key === '0') setView(initialViewport());
		else return;
		event.preventDefault();
	});

	// A dialog is single-use here: remove it so repeated opens cannot pile up
	// detached nodes and stale listeners in the document.
	dialog.addEventListener('close', () => dialog.remove());

	apply();
	dialog.showModal();
}

function buildToolbar(
	doc: Document,
	actions: { zoomIn: () => void; zoomOut: () => void; reset: () => void; close: () => void }
): HTMLElement {
	const bar = doc.createElement('div');
	bar.className = 'diagram-fullscreen__toolbar';
	const buttons: Array<[string, string, () => void]> = [
		['−', m.diagram_fullscreen_zoom_out(), actions.zoomOut],
		['+', m.diagram_fullscreen_zoom_in(), actions.zoomIn],
		['⤢', m.diagram_fullscreen_reset(), actions.reset],
		['✕', m.diagram_fullscreen_close(), actions.close],
	];
	for (const [glyph, label, onClick] of buttons) {
		const button = doc.createElement('button');
		button.type = 'button';
		button.className = 'diagram-fullscreen__button';
		button.textContent = glyph;
		button.title = label;
		button.setAttribute('aria-label', label);
		button.addEventListener('click', onClick);
		bar.appendChild(button);
	}
	return bar;
}
