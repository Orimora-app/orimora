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

- Yjs ist die Live-CRDT-Wahrheit während einer Session; die kanonische Persistenz bleibt
  ProseMirror-JSON in der DB (`document.content`). Persistenz debounced, nicht pro Keystroke.
- Kein Vertrauen in Client-gelieferte Awareness/Metadaten für Autorisierung.

## Laden: nie leer statt kaputt

- `loadCollabInitialState` (`collab-load.ts`) **wirft**, wenn sich der gespeicherte Inhalt nicht
  umwandeln oder der Zustand nicht speichern lässt (`CollabLoadError` bzw. `InfrastructureError`).
  `null` ist nur für „Dokument fehlt, im Papierkorb oder wirklich leer" erlaubt. Ein `null` im
  Fehlerfall lädt das Dokument leer, und der erste Tastendruck oder der nächste Body-Command
  ersetzt den echten Text.
- Der Client hält den Editor über `CollabGate` schreibgeschützt bis zum ersten Sync und dauerhaft,
  wenn der Aufbau scheitert oder der Server ablehnt. Kein „Fallback auf lokales Bearbeiten":
  Ohne Verbindung erreicht Getipptes den Yjs-Zustand nie.
- `findUnloadableDocuments` (`collab-load-check.ts`) zeigt Admins, welche Dokumente die
  Umwandlung nicht bestehen würden; es nutzt dieselbe Funktion `contentToYState`.

## Secret

Optionaler Shared Secret zwischen SvelteKit und Hocuspocus (`config.collabSecret`) als
zusätzliche Schicht — wenn gesetzt, beidseitig prüfen.
