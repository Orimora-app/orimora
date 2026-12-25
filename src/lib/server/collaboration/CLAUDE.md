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

## State & Persistenz: ein Schreiber (Design v3, `audit/2026-11-26-editor-yjs-design-v3.md`)

- `yjs_documents.state` ist der Dokumenttext. `documents.content`/`text` ist seine Projektion
  für Export, Suche, MCP-Lesen und Backlinks.
- **Nur `commitBody` (`body-commit.ts`) schreibt die Projektion**, immer zusammen mit dem
  Zustand, aus dem sie stammt, in einer Transaktion. Aufrufer: der Store-Hook
  (`collab-store.ts`) und der Body-Command-Port (`document-body-service.ts`). Kein neuer Pfad
  schreibt `content`/`text` an `commitBody` vorbei; der einzige weitere Schreiber ist der
  Alt-Pfad für **nicht** kollaborative Dokumente (`services/legacy-body-write.ts`).
- **Sperrreihenfolge, für jeden Schreiber:** erst `document.saveMutex` (außerhalb jeder
  Transaktion), dann in der Transaktion die `documents`-Zeile `FOR NO KEY UPDATE`, erst danach
  `yjs_documents`. Nie `FOR UPDATE`: Das verklemmt sich mit den Fremdschlüssel-Sperren der
  Backlinks (Test: `body-commit.race.test.ts`).
- **Port** (`port-commit.ts`): unter der Mutex zuerst ausstehende Editor-Änderungen über
  `storeCollabDocument` committen (sie gehören ihren Autoren), **wiederholt, solange Editoren
  während der `await`s weiter senden** (`settleEditorChanges`). Danach Mutation, Schnappschuss
  und Historien-Delta **ohne `await` dazwischen**; sonst landet Getipptes im Commit des
  API-Akteurs. Scheitert der Commit, macht ein `Y.UndoManager` genau diese Mutation rückgängig.
- Zustand und Projektion stammen aus **einem** synchronen Schnappschuss (`snapshotYDoc`), kein
  `await` dazwischen.
- **Verlauf im Commit** (`audit/2026-12-24-pflegezyklus-kaizen-design.md`, S0-6): Auch der
  Store-Hook schreibt seinen Verlaufseintrag in der Transaktion des Commits. Das Delta
  (`editorHistoryDelta`) entsteht im selben Takt wie der Schnappschuss, gegen den vorher
  gelesenen Verlaufsstand. „Schon protokolliert?" vergleicht **Yjs-Snapshots**
  (`Y.equalSnapshots`), nie nur Zustandsvektoren: Reines Löschen bewegt keine Clock.
- **Der Text hat Vorrang vor dem Verlauf.** Nichts am Verlauf darf das Speichern des Getippten
  verhindern: Verlaufsstand lesen, Delta bilden und Eintrag schreiben (`history-capture.ts`)
  geben einen Fehler zurück, statt zu werfen; der Eintrag läuft in einem Savepoint. Der Text
  wird gespeichert, der Fehler nach dem Commit gemeldet (`fatal`, einmal je Dokument), und der
  Eintrag bleibt seinen Autoren **geschuldet** (`oweHistoryAuthors` in `collab-authors.ts`).
  Geschuldete Autoren stehen nur im nächsten Verlaufseintrag, nie wieder unter den Autoren des
  Fensters: Punkte und Benachrichtigungen haben sie für diese Änderung schon bekommen. Ein
  vorübergehender Fehler plant sofort einen weiteren Store für den Eintrag. Was ein Eintrag
  verpasst hat, holt der nächste Store nach, sonst das nächste Laden (`recordBaseline`,
  Herkunft `system`, unter der Zeilensperre des Dokuments). Der Port bleibt strenger: Solange
  Editor-Autoren offen sind **oder ein Eintrag geschuldet ist**, schreibt er nicht
  (`settleEditorChanges`, `hasUnsettledEditorWork`), und scheitert sein eigener Eintrag,
  scheitert der Aufruf.
- **Pflegezustand** (`audit/2026-12-24-pflegezyklus-kaizen-design.md`, Stufe 1): `commitBody`
  setzt `documents.verifiedAt`, wenn sich der normalisierte Text geändert hat und die zuständige
  Person unter den **Sitzungs-Autoren** des Commits ist (`changeVerifies` in
  `services/document-maintenance.ts`). Nur der Store-Hook übergibt `sessionAuthorUserIds`; der Port
  (MCP, REST, Wiederherstellen) nie, auch nicht für die zuständige Person. `textChanged` im
  Ergebnis steuert außerdem die Punkte-Handlung „Wissen gepflegt". Ändert sich der Text, ohne
  dass der Commit bestätigt, merkt er den Zeitpunkt in `documents.unverifiedChangeAt`
  (`markChangedWithoutVerifying`); jede Bestätigung leert ihn.
- **Prüfbestätigung „Stimmt noch"** (`document-review-service.ts` → `confirmDocumentReview`):
  erst speichern, dann bestätigen. Sie läuft unter `saveMutex`, lässt offene Editor-Änderungen
  über `settleEditorChanges` festschreiben und schreibt dann in einer Transaktion auf der
  gesperrten `documents`-Zeile den Eintrag in `document_reviews` (Hash, `bodyVersion`, `atSeq`)
  und `verifiedAt` (`recordDocumentReview`). Den Body ändert sie nie. Nur aus einer Sitzung; die
  Route `POST /api/documents.review.confirm` weist API-Schlüssel ab. Keine Punkte (E5).
- Nebenwirkungen (Punkte, Webhook, Leser-Benachrichtigung, Erwähnungen) laufen nach dem
  Commit und nur bei `changed` (`body-effects.ts`). Autoren erfasst `collab-authors.ts` je
  Speicherfenster aus dem Kontext jeder Verbindung, nie aus `lastContext`.
- Der Editor schickt **keinen** Text per HTTP. `POST /api/documents.update` nimmt nur Titel,
  Emoji und Breite.
- Lässt sich die Projektion nicht schreiben, wird der Zustand allein gespeichert und `fatal`
  gemeldet.
- **DB-Fehler verlassen den Body-Schreibpfad nur redigiert** (`redactDbError`, `db-error.ts`):
  Drizzle schreibt alle Query-Parameter in die Message, hier also Dokumenttext und Yjs-Zustand.
  Weder Logger noch Error-Tracker entfernen das, und Hocuspocus gibt Hook-Fehler per
  `console.error` aus. Neue Schreibstellen (Commit, Historie, Laden) fangen und redigieren selbst.
- **Vorübergehende Fehler** (Deadlock, Lock-Timeout, Serialisierung, DB-Neustart, abgerissene
  Verbindung; Liste: `isTransientDbError`) plant der Store-Hook selbst neu
  (`storeDocumentHooks`, max. 30 Versuche). Hocuspocus 4.9 tut das **nicht**: Ein gescheiterter
  Store wird nur geloggt, und ohne ausstehenden Store entlädt es das Dokument und verwirft das
  Ungespeicherte.
- Kein Vertrauen in Client-gelieferte Awareness/Metadaten für Autorisierung.

## Generation und lokaler Puffer

- `loadCollabInitialState` legt die Zeile in `yjs_documents` unter der Zeilensperre an, **auch
  für leere Dokumente**. Ab dem Laden lehnt der Alt-Schreibpfad das Dokument ab.
- `yjs_documents.generation` wird beim Anlegen der Zeile gesetzt und nie geändert. Wer die Zeile
  löscht und neu aufbaut, erzeugt eine neue Generation. Der Server schickt sie dem Editor nach
  dem Verbinden (`collab-generation.ts`).
- Nach jedem erfolgreichen Store (und beim Verbinden) meldet der Server einen **Yjs-Snapshot**
  des Gespeicherten (Zustandsvektor **und** Delete-Set; `orimora:stored`, `announceStored`). Ein
  Zustandsvektor allein reicht nicht: Reine Löschungen bewegen keine Clock. Nur das heißt
  „gespeichert": Puffer, Speicheranzeige und Abmelde-Rückfrage fragen den `PersistenceTracker`
  (`Y.snapshotContainsUpdate`), nie „vom Server empfangen".
- Der Browser puffert nur lokal getippte Updates, je Tab, unter einer Web-Lock
  (`components/editor/local-buffer/`). Ein Puffer anderer Generation wird **nie** gemischt
  (sonst verdoppelt sich der Text), sondern dem Nutzer als Datei angeboten.
- Der Puffer schreibt gebündelt (eine IndexedDB-Transaktion je Schub) und fragt beim Schließen,
  solange etwas ungeschrieben ist. Index: ein `localStorage`-Key pro Puffer. Abgelaufene Puffer
  (30 Tage) löscht der App-Start; ein Zugriffsentzug, auch nach dem Sync, löscht sie sofort.

## Herunterfahren

`server.js` ruft `__collabShutdown` (`collab-shutdown.ts`) **vor** `httpServer.close`: neue
Verbindungen 503, alle Collab-Sockets schließen (Code 1012), ausstehende Stores ausführen,
warten bis kein Dokument mehr geladen ist (max. 15 s). Sockets, die den Close-Handshake nach
1 s nicht beendet haben, werden hart getrennt. `hocuspocus.closeConnections()` reicht nicht, es
schließt die Sockets nicht.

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
