# Editor (TipTap + ProseMirror)

> Gilt für `src/lib/editor/**`. Übersetzt aus `.cursor/rules/editor.mdc`. Mobile-Editor-
> Regeln zusätzlich im Root-`CLAUDE.md` (Responsive-Abschnitt).

## Architektur

- TipTap als Wrapper um ProseMirror (reduziert Boilerplate).
- Extensions **einzeln** importieren – nie das volle `StarterKit` blind nehmen.
- Svelte-Wrapper-Komponente: `$lib/editor/Editor.svelte`; Extensions in
  `$lib/editor/extensions/`.

## Extension-Struktur

```typescript
import { Extension } from '@tiptap/core';

export const CustomExtension = Extension.create({
	name: 'customExtension',
	addOptions() {
		return {
			/* typisierte Optionen */
		};
	},
	addCommands() {
		return {
			/* Commands */
		};
	},
});
```

## Serialisierung

- Internes Format: ProseMirror JSON (`content` JSONB in DB).
- Export: Markdown (prosemirror-markdown oder custom serializer); Import: Markdown →
  ProseMirror.
- **Kein** HTML als Speicherformat.

## Collaboration (aktiv)

- `y-prosemirror` für Yjs-Anbindung; Collaboration-Plugin als TipTap-Extension; Awareness
  über Yjs-Awareness-Protokoll. Server-Seite + Limits: `src/lib/server/collaboration/CLAUDE.md`.

## Performance

- Lazy Loading für schwere Extensions (Mermaid, KaTeX); Debounced Saves (300 ms nach letztem
  Keystroke); große Dokumente: Virtualisierung prüfen.

## Tastenkürzel

- Standard-ProseMirror-Keymaps beibehalten; zusätzliche Shortcuts in
  `KeyboardShortcuts`-Komponente dokumentieren; Slash-Command (`/`) für Block-Einfügung.
