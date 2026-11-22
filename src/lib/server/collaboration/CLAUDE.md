# Echtzeit-Kollaboration (Yjs + Hocuspocus)

> Gilt für `src/lib/server/collaboration/**`. Quelle: `collaboration/hocuspocus.ts`,
> `yjs-state-size-guard.ts`. Audit-Bezug: L-6. (Aktiv in Produktion — kein „Phase 4" mehr.)

## Auth am Socket

Die WebSocket-Verbindung wird **vor** dem Document-Join autorisiert (`onAuthenticate`):
gültige Session + Read-Zugriff auf das Ziel-Dokument über die Access-Control-Services
(`policies/CLAUDE.md`). Kein implizites „wer die Doc-ID kennt, darf joinen". Write-Zugriff
entscheidet, ob Updates akzeptiert werden, nicht nur das Joinen.

## Größen-Limit (Pflicht)

Eingehende Yjs-Messages und der akkumulierte Doc-State sind **begrenzt** (`yjs-state-size-guard`).
Unbegrenzte Yjs-Messages = Memory-DoS (L-6). Das Limit nie entfernen; neue Sync-Pfade müssen
durch den Guard.

## State & Persistenz

- Der Yjs-Zustand (`yjs_documents.state`) ist der maßgebliche Dokument-Body, sobald er
  existiert: `loadCollabInitialState` bevorzugt ihn. `documents.content`/`text` ist eine
  **Projektion** daraus (ProseMirror-JSON für Export, Suche, MCP-Lesen), geschrieben vom
  Store-Mirror (`mirrorYStateToDocumentContent`). Persistenz debounced, nicht pro Keystroke.
- Body-Schreiber gehen durch den CRDT, nie an ihm vorbei in die Spalte: externe Schreiber
  über den Body-Command Port (`document-body-service.ts`), der Editor-HTTP-Save über
  `saveEditorBody` (`editor-save.ts`), das den Client-Body verwirft, sobald ein Yjs-Zustand
  existiert, und nur Metadaten (`revision`, `lastModifiedById`, Backlinks) auf dem
  maßgeblichen Inhalt fortschreibt.
- Kein Vertrauen in Client-gelieferte Awareness/Metadaten für Autorisierung.

## Secret

Optionaler Shared Secret zwischen SvelteKit und Hocuspocus (`config.collabSecret`) als
zusätzliche Schicht — wenn gesetzt, beidseitig prüfen.
