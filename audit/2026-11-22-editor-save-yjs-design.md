# Editor-Speichern und Yjs: ein Schreiber für den Dokumenttext

Stand: 2026-11-23. Status: **Version 2, zweite Kritik liegt vor (Abschnitt 18): mit Auflagen. Nicht zur Umsetzung freigegeben.** Bezug: Issue #52.

**Abgelöst durch Version 3** (`2026-11-26-editor-yjs-design-v3.md`). Dieses Dokument bleibt als Herleitung stehen.

Version 1 (Vorschlag „Option c, gehärtet“), die erste Kritik (K1, K2, H1, H2, M1, M2, Auflagen A1
bis A5) und der Abgleich mit dem Teil-Fix stehen gekürzt im Anhang „Historie“. Version 2 legt für
jede Auflage eine Lösung fest und belegt jede Aussage über bestehenden Code mit Datei und Funktion.
Geprüft wurde der Stand von `dev` (d1331f2) und `fix/editor-save-yjs` (a4f1854), dazu die
installierten Pakete `@hocuspocus/server` 4.9.0, `@hocuspocus/provider` 4.9.0 und `async-mutex`
0.5.0 in `node_modules`. Es wurde kein Code geändert und nichts davon ausgeführt, außer einem
Einzelversuch zu `http.Server.close` (Abschnitt 8). Was nicht geprüft werden konnte, steht in
Abschnitt 17.

## 1. Problem

Der Text eines Dokuments hat zwei Speicherorte:

- `yjs_documents.state`: der Yjs-Zustand. Sobald er existiert, ist er maßgeblich; Editor und
  Body-Command Port (MCP, REST v1, Checkpoints) laden und schreiben ihn.
- `documents.content` und `documents.text`: die Projektion. Export, Suche, MCP-Lesen und der
  Plugin-Pull lesen sie.

Die Projektion hat heute zwei Schreiber: den Mirror im Store-Hook (2 bis 10 Sekunden nach einer
Änderung) und den HTTP-Save des Editors (`POST /api/documents.update`, entprellt 1 Sekunde, dazu
Strg+S und `sendBeacon`). Der HTTP-Save schreibt den Text, den **dieser Browser-Tab** sieht, und
prüft nicht, ob er zum Yjs-Zustand passt. Er trägt außerdem die Nebenwirkungen: `revision`,
`lastModifiedById`, Backlinks, Punkte, Webhook `document.updated.debounced`,
Reader-Benachrichtigung, Mention-Pings.

## 2. Ziel und Invarianten

Version 2 ist richtig, wenn diese fünf Sätze gelten. Jeder ist am Code widerlegbar.

| Nr. | Invariante                                                                                                                                                                      | Auflage |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| I1  | Hat ein Dokument eine Zeile in `yjs_documents`, stammt jeder Wert von `documents.content`/`text` aus dem Yjs-Zustand, der in derselben Transaktion gespeichert wird oder wurde. | A3      |
| I2  | Die Zeile entsteht beim ersten Laden, auch für leere Dokumente, unter der Zeilensperre auf `documents`. „Kollaborativ“ ist danach eine reine Datenbankbedingung.                | A4      |
| I3  | Ein Dokument wird nie mit anderem Inhalt in den Collab-Server geladen als dem gespeicherten. Scheitert das Laden, gibt es kein geladenes Dokument.                              | A1      |
| I4  | Der Editor nimmt nur Änderungen an, wenn sie den Yjs-Zustand erreichen können. Sonst ist er schreibgeschützt und sagt, warum.                                                   | A2      |
| I5  | Nebenwirkungen laufen genau dann, wenn sich die Projektion seit ihrem letzten Lauf geändert hat. Kein Lauf ohne Änderung, keine Änderung ohne Lauf beim nächsten Save.          | A5      |

## 3. Befunde am Code

### 3.1 Bestätigt

| Nr. | Befund                                                                                                                                                                                                                                                                              | Beleg                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| B1  | Scheitert die Umwandlung oder das anschließende INSERT, loggt `loadCollabInitialState`, meldet `fatal` an den Error-Tracker und gibt `null` zurück. `Database.onLoadDocument` wendet bei `null` nichts an, das Dokument lädt leer.                                                  | `collaboration/hocuspocus.ts` `loadCollabInitialState` (catch-Zweig); `@hocuspocus/extension-database` `Database.ts`         |
| B2  | Wirft `fetch`, zerstört Hocuspocus das Dokument und reicht den Fehler weiter. Es landet nicht in `hocuspocus.documents`. Der Client bekommt nach `authenticated` eine Nachricht `permission-denied` mit `error.reason ?? "permission-denied"`; der Socket bleibt offen.             | `@hocuspocus/server` `Hocuspocus.loadDocument` (catch), `createDocument`, `ClientConnection` (catch um `setUpNewConnection`) |
| B3  | Der Provider meldet diese Nachricht als `authenticationFailed` mit `reason`. Der Client behandelt das heute immer als Rechteproblem, stoppt die Wiederholung und friert den Editor ein.                                                                                             | `@hocuspocus/provider` `permissionDeniedHandler`; `editor/collaboration-provider.ts` `createCollaborationConnection`         |
| B4  | Vor dem ersten Sync ist der Editor editierbar und zeigt den serverseitig gerenderten Inhalt. Die Yjs-Plugins kommen erst nach dem Sync dazu und ersetzen dann den sichtbaren Inhalt. Vorher Getipptes geht dabei verloren; `onUpdate` sendet vor dem Sync nichts (`contentLoaded`). | `editor/Editor.svelte` (`onMount`, `onSynced`, `onUpdate`)                                                                   |
| B5  | `y-indexeddb` steht in `package.json`, wird aber nirgends importiert. `CollaborationConnection.indexedDb` ist fest `null`. Lokale Änderungen liegen nur im Arbeitsspeicher des Tabs.                                                                                                | `editor/collaboration-provider.ts`; Suche nach `y-indexeddb` und `IndexeddbPersistence` in `src` und `e2e` ohne Treffer      |
| B6  | Der Store-Hook entprellt mit 2 Sekunden, höchstens 10. Er läuft unter `document.saveMutex`. Er schreibt erst den Zustand, dann getrennt und „best effort“ die Projektion, dann die Historie. Keine gemeinsame Transaktion.                                                          | `hocuspocus.ts` `getCollaborationServer` (`debounce`, `maxDebounce`, `store`); `Hocuspocus.storeDocumentHooks`               |
| B7  | `applyBodyCommand` schreibt Zustand, Projektion, Metadaten und Historie in einer Transaktion, aber ohne `saveMutex`, und sperrt zuerst `yjs_documents`, dann `documents`. `conn.disconnect()` löst danach sofort einen Store aus.                                                   | `collaboration/document-body-service.ts` `applyBodyCommand`; `@hocuspocus/server` `DirectConnection.disconnect`              |
| B8  | `Hocuspocus.flushPendingStores()` existiert in 4.9.0. Die App ruft es nirgends auf. Es gibt die Promises der Stores nicht zurück, man kann also nicht darauf warten.                                                                                                                | `@hocuspocus/server` `Hocuspocus.flushPendingStores`; Suche in `src` und `server.js` ohne Treffer                            |
| B9  | Beim Herunterfahren wartet `gracefulShutdown` zuerst auf `httpServer.close`. Der Collab-Server wird nie geleert oder geschlossen. `__gracefulShutdown` stoppt nur Worker und Mailer.                                                                                                | `server.js` `gracefulShutdown`; `src/hooks.server.ts` (`__gracefulShutdown`)                                                 |
| B10 | Der Save schreibt `revision`, `lastModifiedById` und Backlinks bei jedem Aufruf. Punkte und Webhook feuern in der Route ebenfalls bei jedem Aufruf. Nur Reader-Benachrichtigung und Mention-Vergleich hängen an `contentChanged`.                                                   | `services/documents.ts` `saveDocumentContent`, `recordContentUpdate`; `routes/api/documents.update/+server.ts` `POST`        |
| B11 | `persistContent` erhöht `bodyVersion` bei jedem Aufruf, auch bei gleichem Inhalt. Der Mirror ruft es bei jedem Store auf.                                                                                                                                                           | `services/documents.ts` `persistContent`; `hocuspocus.ts` `mirrorYStateToDocumentContent`                                    |
| B12 | `hasCollabState` wird nur an drei Stellen im Alt-Schreibpfad des eigenständigen MCP-Prozesses benutzt, jeweils als Prüfung vor dem Schreiben, nicht in einer Transaktion. Sonst fragt nur das Divergenz-Skript die Tabelle ab.                                                      | `mcp/body-service.ts` `createGuardedLegacyBodyService`; `scripts/collab-divergence-report.mjs` `buildReport`                 |

### 3.2 Abweichungen von den Annahmen der ersten Kritik

| Nr. | Annahme                                                              | Tatsächlicher Stand                                                                                                                                                                                                                                                                                                                                        | Beleg                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | H2: Der Mention-Ping entfällt, wenn der Mirror vor dem Save schrieb. | Editor-Mentions pingen heute **nie**. Die Vorschlagsliste liefert `id: 'user:<uuid>'`, Tiptap übernimmt das unverändert in `attrs.id`, und `extractMentionUserIds` akzeptiert nur eine nackte UUID (`^…$`). Der Test deckt nur nackte UUIDs ab.                                                                                                            | `services/mentions-suggest.ts` (Zeile mit `` `user:${u.id}` ``); `services/mentions.ts` `UUID_REGEX`, `extractMentionUserIds`; `@tiptap/extension-mention` `get-default-suggestion-attributes.ts`; `services/mentions.test.ts` |
| D2  | K1: Betroffen ist nur die gescheiterte Umwandlung.                   | Es gibt drei weitere Wege zum leeren Laden: (a) das INSERT scheitert, etwa an der Größengrenze `yjs_documents_state_max_size`, und fällt in denselben catch; (b) ein Dokument im Papierkorb liefert `null`; (c) ein fehlendes Dokument liefert `null`. Zu (b): `loadResourceOwnerInfo` filtert `deletedAt` nicht, `onAuthenticate` lässt den Socket zu.    | `hocuspocus.ts` `loadCollabInitialState`; `services/access-control.ts` `loadResourceOwnerInfo`                                                                                                                                 |
| D3  | A3: Beim Herunterfahren Stores leeren genügt.                        | `http.Server.close` ruft seinen Callback nicht auf, solange ein hochgestufter Socket offen ist (Einzelversuch, Abschnitt 8). Mit einem offenen Editor-Tab läuft `gracefulShutdown` deshalb bis zum harten Abbruch nach `SHUTDOWN_TIMEOUT_MS`; alles nach `httpServer.close` wird nie erreicht. Dasselbe gilt für die SSE-Verbindungen von MCP und AI-Chat. | `server.js` `gracefulShutdown`; `mcp/sse-heartbeat.ts`, `routes/api/ai.chat/+server.ts`                                                                                                                                        |
| D4  | M1: Nur Save und Store konkurrieren.                                 | Auch der Port schreibt ohne `saveMutex` und mit umgekehrter Sperrreihenfolge (B7). Führt Version 2 die Reihenfolge „erst `documents`, dann `yjs_documents`“ ein, kann sie mit dem Port verklemmen. Der Port muss mitgezogen werden.                                                                                                                        | `document-body-service.ts` `applyBodyCommand`                                                                                                                                                                                  |
| D5  | M2/A4: Die Zeile fehlt bis zum ersten Store.                         | Für Dokumente mit Inhalt legt schon das erste Laden die Zeile an, auch bei reinem Lesen. Sie fehlt nur bei leerer Spalte. A4 betrifft also ausschließlich leere Dokumente.                                                                                                                                                                                 | `hocuspocus.ts` `loadCollabInitialState` (INSERT nach der Umwandlung)                                                                                                                                                          |
| D6  | K2: Es reicht, bis zum ersten Sync zu sperren.                       | Nach dem ersten Sync hört der Editor nicht mehr auf `authenticationFailed` (`cleanup` entfernt beide Listener). Läuft die Session ab oder wird das Recht entzogen, bleibt der Editor nach dem nächsten Reconnect editierbar und speichert nichts.                                                                                                          | `collaboration-provider.ts` `createCollaborationConnection` (`whenSynced`, `cleanup`)                                                                                                                                          |
| D7  | Abgleich: Die Tests des Teil-Fix prüfen den Produktionspfad.         | Der Test-Server baut den Store-Hook nach (`persistYState` plus Mirror), statt den Produktionscode aufzurufen. Änderungen am echten Hook wären in diesen Tests unsichtbar.                                                                                                                                                                                  | `src/tests/helpers/collab.ts` `makeTestCollabServer`                                                                                                                                                                           |
| D8  | Option a: Im Store-Hook fehlt die Zuordnung zum Nutzer.              | `payload.lastContext.user.id` ist vorhanden und wird für die Historie schon benutzt. Die Zuordnung ist „letzter Schreiber im Entprellfenster“. Version 2 bleibt trotzdem bei der Auslösung durch den Save (Abschnitt 4.5).                                                                                                                                 | `collaboration/history-capture.ts` `captureEditorUpdate`                                                                                                                                                                       |
| D9  | Die Speicheranzeige im Editor zeigt den Speicherstand.               | Sie ist eine reine Zeitsteuerung: 1 Sekunde nach einer Änderung „gespeichert“, unabhängig von Verbindung und Antwort. Die Meldung `ui_offline` behauptet „Änderungen werden lokal gespeichert“, was ohne IndexedDB nur für den Arbeitsspeicher stimmt.                                                                                                     | `Editor.svelte` `triggerSaveIndicator`; `messages/de.json` `ui_offline`                                                                                                                                                        |

## 4. Lösung

Überblick: Es gibt genau eine Funktion, die Zustand und Projektion schreibt. Store-Hook, HTTP-Save
und Port rufen sie unter derselben Sperre auf. Der HTTP-Save verwirft den Text des Clients und
löst nur noch zwei Dinge aus: ein vorgezogenes Schreiben aus dem geladenen Yjs-Dokument und die
Nebenwirkungen.

### 4.1 Sperr- und Transaktionsregeln (gelten für alle Schreiber)

1. Prozesslokale Sperre: `document.saveMutex` des geladenen Hocuspocus-Dokuments. Der Store-Hook
   läuft schon darunter (`Hocuspocus.storeDocumentHooks`). Save und Port nehmen sie neu.
2. Die Mutex wird **vor** dem Öffnen einer Transaktion genommen, nie umgekehrt. Wer auf die Mutex
   wartet, hält keine Datenbankverbindung.
3. In der Transaktion zuerst die Zeile in `documents` sperren (`SELECT … FOR UPDATE` über
   Drizzle `.for('update')`), danach `yjs_documents` anfassen. Diese Reihenfolge gilt für Laden,
   Store, Save, Port und den Alt-Schreibpfad.
4. Zustand und Projektion werden aus **einem** synchronen Schnappschuss gebildet:
   `Y.encodeStateAsUpdate(doc)` und `yDocToProsemirrorJSON(doc, 'prosemirror')` im selben Tick,
   ohne `await` dazwischen. Die Module `yjs` und `y-prosemirror` werden vorher geladen.
5. Solange die Mutex belegt ist oder jemand auf sie wartet, entlädt Hocuspocus das Dokument nicht
   (`Hocuspocus.shouldUnloadDocument` prüft `saveMutex.isLocked()`; `async-mutex` reicht die
   Sperre beim Freigeben synchron an den nächsten Wartenden weiter, `Semaphore._dispatchItem`).
   Trotzdem prüft jeder Schreiber nach dem Erhalt der Mutex, ob
   `hocuspocus.documents.get(id)` noch dasselbe Objekt ist, und behandelt das Dokument sonst als
   nicht geladen.

| Schreiber                | Mutex    | Transaktion                                                              | Schreibt Zustand              | Schreibt Projektion    | Nebenwirkungen    |
| ------------------------ | -------- | ------------------------------------------------------------------------ | ----------------------------- | ---------------------- | ----------------- |
| Laden (erstes Mal)       | keine    | Zeilensperre, Zeile in `yjs_documents` anlegen                           | ja, aus der Spalte            | nein                   | keine             |
| Store-Hook               | ja       | Zeilensperre, Zustand, Projektion                                        | immer                         | nur bei Änderung       | keine             |
| HTTP-Save, geladen       | ja (neu) | Zeilensperre, Zustand, Projektion, Metadaten                             | nur bei geänderter Projektion | nur bei Änderung       | wenn fällig (4.5) |
| HTTP-Save, nicht geladen | keine    | Zeilensperre, Metadaten                                                  | nein                          | nein                   | wenn fällig (4.5) |
| Port                     | ja (neu) | Zeilensperre (neu), Zustand, Projektion, Metadaten, Historie             | immer                         | immer                  | wie heute         |
| Alt-Schreibpfad ohne Yjs | keine    | Zeilensperre (neu), Prüfung „keine Zeile in `yjs_documents`“, Projektion | nein                          | ja, Text des Aufrufers | wie heute         |

### 4.2 A1: Ladefehler wirft

Datei: neues Modul `src/lib/server/collaboration/collab-load.ts`. `loadCollabInitialState` zieht aus
`hocuspocus.ts` dorthin um (vollständig, mit Kommentar), weil `hocuspocus.ts` mit 656 Zeilen genau
auf seinem Budget in `scripts/file-size-baseline.json` liegt und nicht wachsen darf.

Ablauf, alles in **einer** Transaktion (`db.transaction`):

1. `SELECT content, deleted_at FROM documents WHERE id = $1 FOR UPDATE`.
2. Keine Zeile oder `deleted_at` gesetzt: `throw new CollabLoadError('document-not-found')`.
3. `SELECT state FROM yjs_documents WHERE document_id = $1`. Treffer: Zustand zurückgeben.
4. `content IS NULL`: Zustand eines leeren `Y.Doc` bilden (A4, Abschnitt 4.4).
5. Sonst `prosemirrorJSONToYDoc(getEditorSchema(), content, 'prosemirror')`. Wirft das, loggen,
   wie bisher `fatal` an den Error-Tracker melden und
   `throw new CollabLoadError('document-load-failed', { cause })`.
6. Größenprüfung mit `checkYjsStateSize`. Zu groß: derselbe Fehler wie in Schritt 5.
7. `INSERT INTO yjs_documents … ON CONFLICT DO NOTHING`, Zustand zurückgeben.

Die Funktion gibt nie mehr `null` zurück. Der bisherige Fall „`null` bei leerer Spalte“ wird zum
gespeicherten leeren Zustand, was für Hocuspocus gleichwertig ist (`Database.onLoadDocument`
wendet ein leeres Update an). Jeder Fehler in den Schritten 1 bis 7 rollt die Transaktion zurück
und wirft.

`CollabLoadError` liegt in `collaboration/collab-state.ts`, erbt von `InfrastructureError`
(`subsystem: 'db'`, `server/errors.ts`) und trägt ein Feld
`reason: 'document-load-failed' | 'document-not-found'`. Das Feld ist nötig, weil
`ClientConnection` genau `error.reason` an den Client schickt (B2). Die bestehende
`CollabAuthRejection` hat kein solches Feld und kommt weiter als `permission-denied` an.

Folgen des Wurfs, am installierten Paket geprüft:

- Socket-Verbindung: `Hocuspocus.loadDocument` zerstört das Dokument, `createDocument` entfernt es
  aus `loadingDocuments`, es gibt kein geladenes Dokument und damit keinen Store. Weitere Clients,
  die auf dasselbe Laden warten, bekommen dieselbe Ablehnung. `Hocuspocus.hooks` schreibt
  zusätzlich `[onLoadDocument]` mit dem Fehler auf `console.error`; das lässt sich nicht
  abschalten und ist hinzunehmen.
- Direkte Verbindung: `openDirectConnection` wirft, `applyBodyCommand` reicht den Fehler durch
  (der Aufruf steht vor dem `try`). Es wird nichts geschrieben. Aufrufer, die `mapAppError`
  nutzen, antworten mit 503 und melden an den Error-Tracker; wie die MCP-Werkzeuge den Fehler
  abbilden, ist nicht geprüft (Abschnitt 17).

Client, Datei `collaboration-provider.ts`:

- `onAuthFailed` unterscheidet nach `reason`. `document-load-failed` und `document-not-found`
  ergeben einen neuen `CollabLoadFailedError`, alles andere wie bisher `CollabAccessDeniedError`.
  In beiden Fällen `provider.disconnect()`, damit kein Wiederholungssturm entsteht (jeder Versuch
  würde erneut umwandeln und erneut `fatal` melden).
- `startCollaboration` bekommt den Hook `onLoadFailed`.
- Der Editor geht in die Phase `load-failed` (Abschnitt 4.3): schreibgeschützt, der serverseitig
  gerenderte Inhalt bleibt sichtbar (er ist der echte Text aus der Spalte), Hinweis mit Rolle
  `alert`: „Dieses Dokument kann gerade nicht zum Bearbeiten geöffnet werden. Der gespeicherte
  Inhalt ist unverändert.“ plus Schaltfläche „Neu laden“.
- `ui/ConnectionStatus.svelte` zeigt bei diesen beiden Gründen nicht mehr die Meldung
  `ui_collab_access_denied`.

Was A1 nicht tut: Es gibt keine Heuristik „leere Projektion nicht über Text schreiben“
(Entscheidung 2 aus Version 1). Die Ursache ist beseitigt, und eine solche Sperre träfe auch das
legitime Leeren eines Dokuments.

### 4.3 A2: Editor ohne Sync schreibgeschützt

Der Zustand zieht in ein neues Modul `src/lib/components/editor/collab-phase.svelte.ts`, weil
`Editor.svelte` (1219 Zeilen, Budget 1227) kaum Platz hat. Die Variablen `collabDenied` (dev) und
`collabFailed` (Branch) entfallen zugunsten einer Phase:

| Phase         | Wann                                                              | Editierbar | Anzeige                                                                             |
| ------------- | ----------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| `none`        | kein `collabUrl` (Vorlagen-Editor, Share-Ansicht)                 | wie Prop   | wie heute                                                                           |
| `connecting`  | ab `onMount` bis zum ersten Sync                                  | nein       | bestehender Verbindungsbalken; nach 10 Sekunden zusätzlich der Hinweis „Zeitablauf“ |
| `synced`      | nach dem ersten erfolgreichen Sync, auch bei späterer Trennung    | wie Prop   | bei Trennung: Balken „Offline“ mit neuem Text                                       |
| `denied`      | `authenticationFailed` ohne Ladegrund, **vor oder nach** dem Sync | nein       | bestehende Meldung `ui_collab_access_denied`                                        |
| `load-failed` | `authenticationFailed` mit Ladegrund, vor oder nach dem Sync      | nein       | Hinweis aus 4.2                                                                     |
| `unavailable` | Aufbau gescheitert (dynamischer Import, Provider), `onError`      | nein       | Hinweis `editor_collab_unavailable` aus dem Branch                                  |

Festlegungen:

1. Wirksame Editierbarkeit: `editable && (phase === 'none' || phase === 'synced')`. Sie ersetzt
   den Ausdruck im `$effect` mit `setEditorEditable` und die Bedingung der Werkzeugleiste.
2. Auffangnetz gegen programmatische Änderungen: eine kleine Tiptap-Erweiterung `collabGate` mit
   `filterTransaction`. Sie verwirft jede Transaktion mit `docChanged`, solange der Editor im
   Collab-Modus ist und die Phase nicht `synced` ist. `setEditable(false)` sperrt nur Eingaben im
   DOM; Befehle über `editor.commands` (Werkzeugleiste, Seitenfunktionen in
   `routes/(app)/doc/[id]/+page.svelte`) würden sonst weiter wirken. Das Tor wird in `onSynced`
   geöffnet, **bevor** die Yjs-Plugins registriert werden, damit deren erste Transaktion
   durchkommt.
3. Zeitablauf: `COLLAB_SYNC_TIMEOUT_MS = 10_000`, gestartet in `onMount`, beendet bei Sync,
   Endphase oder Abbau. Er ist **kein** Endzustand. Der Provider versucht es weiter; gelingt der
   Sync später, verschwindet der Hinweis und der Editor wird editierbar. Text des Hinweises
   (Rolle `alert`): „Die Live-Verbindung kommt nicht zustande. Das Dokument bleibt
   schreibgeschützt, bis sie steht. Orimora braucht dafür eine WebSocket-Verbindung zum Server.“
   plus „Neu laden“.
4. `denied` und `load-failed` nach dem Sync (D6): `createCollaborationConnection` behält einen
   dauerhaften Listener auf `authenticationFailed` und meldet ihn über einen neuen Hook an den
   Editor. Der Hinweis nennt dann zusätzlich, dass Änderungen seit der Trennung nicht gespeichert
   sind; der Text bleibt markier- und kopierbar.
5. Verbindungsabbruch nach dem Sync: **Weitertippen bleibt erlaubt.** Begründung: Kurze
   Trennungen sind normal (jeder Deploy trennt alle Sockets), Yjs führt lokale Änderungen beim
   Reconnect verlustfrei zusammen, und ein Schreibschutz bei jedem Wackler wäre für Nutzer
   schlechter als das Restrisiko. Das Restrisiko (Tab wird vor dem Reconnect geschlossen) wird
   sichtbar gemacht statt versteckt:
    - `beforeunload`-Warnung, solange `provider.hasUnsyncedChanges` wahr ist. Der Zähler steigt
      bei jeder lokalen Änderung und sinkt erst mit der Bestätigung des Servers
      (`HocuspocusProvider.documentUpdateHandler`, `decrementUnsyncedChanges`).
    - `ui_offline` bekommt einen wahren Text: „Offline. Änderungen sind noch nicht gespeichert
      und werden übertragen, sobald die Verbindung wieder steht.“
    - Die Speicheranzeige (D9) zeigt im Collab-Modus „gespeichert“ nur, wenn der Provider
      verbunden ist und `hasUnsyncedChanges` falsch ist (Ereignis `unsyncedChanges`). Ohne
      Collab bleibt sie, wie sie ist.
    - Keine Zeitgrenze, nach der bei Trennung gesperrt wird. Siehe Entscheidung E3.
6. `y-indexeddb` wird nicht aktiviert (B5). Lokale Dauerspeicherung ändert die Bedeutung des
   ersten Syncs (lokaler Zustand wird mit dem Server zusammengeführt) und braucht ein eigenes
   Design. Die Abhängigkeit bleibt unangetastet.
7. Vorlagen-Editor (`routes/(app)/settings/templates/[id]/edit/+page.svelte`) und Share-Ansicht
   (`routes/share/[urlId]/+page.svelte`) übergeben kein `collabUrl`. Für sie gilt Phase `none`,
   `collabGate` ist wirkungslos, das Verhalten bleibt unverändert. Beides wird getestet
   (Abschnitt 12).
8. Doku: `DEPLOYMENT.md` (Abschnitt zum Proxy und Zeile „Collaboration not working“ in der
   Fehlertabelle) und `KNOWN_LIMITATIONS.md` plus `.de.md` bekommen den Satz: Ohne durchgelassene
   WebSocket-Upgrades auf `/collab` lassen sich Dokumente lesen, aber nicht bearbeiten.
9. Neue Texte in `messages/en.json` und `messages/de.json`, ohne Gedankenstriche, danach
   `yarn paraglide:compile`.

### 4.4 A4: Zeile ab dem ersten Laden, Prüfung in der Transaktion

- Anlegen: Schritt 4 und 7 in Abschnitt 4.2. Für eine leere Spalte wird der Zustand eines leeren
  `Y.Doc` gespeichert. Es wird bewusst kein Absatz erzeugt; der Client füllt das leere Fragment
  wie heute selbst.
- Prüfung: „kollaborativ“ heißt `EXISTS (SELECT 1 FROM yjs_documents WHERE document_id = $1)`,
  ausgeführt **nach** der Zeilensperre auf `documents` in derselben Transaktion. Weil auch das
  Laden diese Sperre nimmt, sind Laden und Schreiben geordnet: Entweder lädt der Collab-Server
  zuerst (dann sieht der Schreiber die Zeile), oder der Schreiber zuerst (dann wandelt das Laden
  den neuen Inhalt um). Die Bedingung „gerade geladen“ aus Version 1 entfällt.
- Alt-Schreibpfad: `saveDocumentContent` (`services/documents.ts`) nimmt die Zeilensperre, prüft
  die Bedingung und wirft bei vorhandener Zeile einen neuen `DocumentIsCollaborativeError`
  (`DomainError`). `createGuardedLegacyBodyService` fängt ihn und liefert wie bisher
  `COLLABORATIVE`. Die vorgelagerten Aufrufe von `hasCollabState` bleiben als schneller Ausstieg,
  sind aber nicht mehr die Schranke.

Folgen für alle Stellen, die die Zeile oder `hasCollabState` abfragen:

| Stelle                                            | Folge                                                                                                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Importe, Vorlagen (`createDocument`)              | Schreiben nur `documents.content`, keine Zeile. Das erste Öffnen oder der erste Port-Aufruf legt sie an. Unverändert.                                                                                        |
| API ohne Editor (MCP im Prozess, REST v1)         | Gehen über den Port, der über `openDirectConnection` lädt. Die Zeile entsteht dabei schon heute; neu ist nur, dass sie beim Laden statt beim ersten Schreiben entsteht.                                      |
| Eigenständiger MCP-Prozess ohne `ORIMORA_API_URL` | Verweigert das Schreiben jetzt auch für **leere** Dokumente, die einmal geöffnet wurden (`DOCUMENT_IS_COLLABORATIVE`). Für Dokumente mit Inhalt galt das schon (D5). Abhilfe wie bisher: `ORIMORA_API_URL`.  |
| Checkpoints (`restoreDocumentToSeq`)              | Laufen über `replaceDocumentBody` und damit den Port. Keine Abfrage der Zeile. Unverändert.                                                                                                                  |
| Divergenz-Skript                                  | Sieht mehr Zeilen (leere Dokumente). Leerer Zustand gegen `NULL`-Spalte ergibt `identical`, weil `normalize` leere Container verwirft und `buildReport` `NULL` als leeres `doc` liest. Keine Änderung nötig. |
| Papierkorb, endgültiges Löschen                   | Die Zeile bleibt im Papierkorb erhalten und fällt beim Löschen über `ON DELETE CASCADE` weg (`db/schema/collaboration.ts`). Unverändert.                                                                     |

### 4.5 A3 und A5: ein Schreiber, Nebenwirkungen nur bei Änderung

**Entscheidung A3: Zustand und Projektion gemeinsam schreiben, auch im Save.** Die andere Variante
(Save schreibt die Projektion gar nicht) scheidet aus: Der Save kommt 1 Sekunde nach dem Tippen,
der Store nach 2 bis 10. Ein Save, der nur Metadaten auf der Spalte rechnet, sähe den alten Stand,
fände keine Änderung und liefe leer. Kommt danach kein weiterer Save (Nutzer hört auf zu tippen),
laufen Backlinks und Mention-Ping für die letzte Änderung nie. Das wäre nur zu heilen, indem alle
Nebenwirkungen in den Store-Hook ziehen (Option a), also der große Umbau.

**Gemeinsame Bausteine**, Datei `collaboration/body-projection.ts`:

- `snapshotYDoc(doc, Y, ypm): BodySnapshot` liefert `{ state, projected }` synchron (Regel 4).
- `writeBodySnapshot(tx, documentId, snapshot, { writeState })` verlangt eine Transaktion und tut
  der Reihe nach: Zeile in `documents` sperren und `content`, `deleted_at`, `mention_baseline`
  lesen; fehlt die Zeile oder liegt sie im Papierkorb, nichts schreiben und `gone` melden;
  Größenprüfung, bei Überschreitung nichts schreiben und `too_large` melden;
  `changed = !bodiesEqual(spalte, snapshot.projected.content)`; Zustand schreiben
  (`persistYState`) bei `writeState: 'always'` oder bei `changed`; Projektion schreiben
  (`persistContent`) nur bei `changed`. Rückgabe: Status, `changed`, der vorherige Spalteninhalt.
- `bodiesEqual(a, b)` in einem neuen Modul `services/body-equality.ts`: vergleicht nach derselben
  Normalisierung wie `normalize` im Divergenz-Skript (Schlüssel sortieren, `null`/`undefined` und
  leere Container verwerfen). Damit zählt der Formunterschied zwischen Editor-JSON und
  Yjs-Projektion (S5) nicht als Änderung. `stableStringify` zieht aus `services/documents.ts`
  dorthin um; das schafft dort den Platz für die Änderungen unten (598 Zeilen, Budget 598).

**Store-Hook**, neues Modul `collaboration/collab-store.ts`, Funktion
`storeCollabDocument(db, payload)`. `hocuspocus.ts` ruft nur noch diese Funktion auf, ebenso
`makeTestCollabServer` (D7). Ablauf: Module laden, `snapshotYDoc(payload.document)` (das von der
Database-Erweiterung mitgelieferte `payload.state` wird nicht mehr benutzt, weil es aus einem
früheren Tick stammen kann als die Projektion), dann
`db.transaction(tx => writeBodySnapshot(tx, …, { writeState: 'always' }))`, danach wie bisher und
weiter „best effort“ `captureEditorUpdate`. Fehlerfälle:

- Die Ableitung der Projektion wirft (Programmfehler): Der Zustand wird allein gespeichert, der
  Fehler geloggt und an den Error-Tracker gemeldet. Der Zustand ist die Wahrheit; ihn wegen einer
  kaputten Ableitung nicht zu speichern, wäre der größere Schaden. Die Projektion ist dann älter,
  nie neuer, I1 bleibt gewahrt.
- Die Transaktion scheitert: Nichts ist geschrieben, der Fehler geht an Hocuspocus, das Dokument
  bleibt im Speicher (`storeDocumentHooks`, „Document stays in memory to avoid data loss“). So
  verhält sich ein gescheitertes `persistYState` schon heute.
- `too_large`: wie heute Warnung und Abbruch, jetzt ohne Projektion (R7).
- `gone`: Warnung, nichts geschrieben. Heute schreibt der Hook für ein Dokument im Papierkorb den
  Zustand, aber nicht die Projektion, und erzeugt so selbst eine Abweichung.

**HTTP-Save**, Datei `collaboration/editor-save.ts`, Funktion `saveEditorBody` (Name und Ort aus
dem Branch, Inhalt neu):

1. `assertResourceAccess` (schreiben, `document.create`), wie heute.
2. `live = server.hocuspocus.documents.get(id)`, nur wenn `!live.isLoading`.
3. Geladen: `live.saveMutex.runExclusive(…)`. Darin Identität prüfen (Regel 5), `snapshotYDoc`,
   dann eine Transaktion mit Schritt 5. Nicht geladen: nur die Transaktion mit Schritt 5, ohne
   Schnappschuss.
4. Der Text aus dem Request wird für ein kollaboratives Dokument nie gelesen.
5. In der Transaktion:
    1. Zeile sperren; fehlt sie (anderes Team, Papierkorb): `null`, die Route antwortet 404.
    2. `kollaborativ = Zeile in yjs_documents vorhanden ODER Schnappschuss vorhanden`.
    3. Kollaborativ mit Schnappschuss: `writeBodySnapshot(…, { writeState: 'if-changed' })`.
       Maßgeblicher Inhalt ist die neue Projektion, bei `too_large` der alte Spalteninhalt.
    4. Kollaborativ ohne Schnappschuss: nichts schreiben, maßgeblich ist die Spalte. Sie wurde
       vom letzten Store zusammen mit dem Zustand geschrieben.
    5. Nicht kollaborativ: maßgeblich ist der Text des Clients; `persistContent` nur, wenn
       `bodiesEqual` eine Änderung zeigt.
    6. Fälligkeit: `body_version > effects_body_version` (nach einem Schreiben in dieser
       Transaktion mit dem erhöhten Wert).
    7. Wenn fällig: neue Mentions bestimmen (unten), dann
       `recordContentUpdate(tx, actor, id, maßgeblicherInhalt)`.
6. Rückgabe: `{ id, revision, updatedAt, contentChanged, newMentionUserIds }`, wobei
   `contentChanged` die Fälligkeit ist.

**Wogegen verglichen wird (A5).** Nicht gegen die Spalte vor dem Save, denn die verschiebt der
Mirror. Sondern gegen zwei Marken, die nur der Lauf der Nebenwirkungen selbst weitersetzt:

| Spalte (neu, `documents`)      | Bedeutung                                                                  | Gesetzt von                                              |
| ------------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| `effects_body_version` integer | Wert von `body_version`, für den die Nebenwirkungen zuletzt gelaufen sind  | `recordContentUpdate`, im selben `UPDATE` wie `revision` |
| `mention_baseline` uuid[]      | Nutzer, die im Inhalt erwähnt waren, als die Nebenwirkungen zuletzt liefen | `recordContentUpdate`; einmalig auch `writeBodySnapshot` |

Damit das trägt, gilt: `body_version` steigt nur noch bei echter Änderung der Projektion. Das
leistet `writeBodySnapshot` (Schreiben nur bei `changed`); heute erhöht jeder Store den Zähler
(B11). `recordContentUpdate` setzt `effects_body_version = body_version` und
`mention_baseline = extractMentionUserIds(content)`. Weil auch der Port und der Alt-Schreibpfad
`recordContentUpdate` rufen, bleiben die Marken dort ohne weiteren Code richtig, und ihre
Änderungen lösen beim nächsten Editor-Save keine doppelten Nebenwirkungen aus.

Ergebnis: Ein Save aus einem veralteten oder getrennten Tab findet `body_version` gleich der Marke
und tut nichts (keine `revision`, keine Punkte, kein Webhook). Hat der Mirror vor dem Save
geschrieben, ist `body_version` größer als die Marke, und der nächste Save holt die Nebenwirkungen
nach, auch wenn das Dokument dann nicht mehr geladen ist (`sendBeacon` nach dem Schließen).

**Mention-Lücke.** `neu = extractMentionUserIds(maßgeblicherInhalt) − Basis`, mit
`Basis = mention_baseline`, falls gesetzt, sonst die Mentions des Spalteninhalts vor dieser
Transaktion (das Verhalten von heute, für Dokumente ohne Marke). Damit zwischen Deploy und erstem
Save nichts verloren geht, setzt `writeBodySnapshot` die Marke einmalig aus dem alten
Spalteninhalt, wenn es die Projektion ändert und die Marke noch `NULL` ist. Die Route löst die
IDs wie bisher gegen Teamzugehörigkeit (`services/mentions.ts`, neue Hilfsfunktion
`resolveMentionTargets`, herausgelöst aus `resolveNewMentions`) und Leserechte
(`listDocumentReaderIds`) auf und schließt den Handelnden aus.

**Mention-Erkennung (D1).** `extractMentionUserIds` akzeptiert `user:<uuid>` (Präfix abschneiden)
und weiter die nackte UUID; `doc:<uuid>` bleibt ausgeschlossen. Ohne diese Korrektur ist die ganze
Mention-Strecke wirkungslos. Folge: Erwähnungen im Editor benachrichtigen zum ersten Mal
überhaupt. Bestehende Erwähnungen lösen nichts aus, weil sie in der Basis landen. Siehe
Entscheidung E2.

**Route** `routes/api/documents.update/+server.ts`: ruft `saveEditorBody`. Punkte (`awardPoints`),
Webhook (`emitDocumentContentUpdated`), Reader-Benachrichtigung und Mention-Pings stehen alle
hinter `if (updated.contentChanged)`. `findDocument` vor dem Save bleibt für
`resolveDocumentUpdateAction`. Titel, Emoji und Breite bleiben unberührt.

**Port** `document-body-service.ts` `applyBodyCommand` (D4), kleinstmöglich: Nach `conn.transact`
läuft der Rest unter `conn.document.saveMutex.runExclusive`. Darin ein frischer `snapshotYDoc`
statt des in `transact` gebildeten `stateBuf`, und die Transaktion beginnt mit der Zeilensperre
auf `documents`. Historie, `recordContentUpdate`, Größenfehler und Rückgabewert bleiben, wie sie
sind.

## 5. Szenarien S1 bis S5, neu bewertet

| Nr. | Szenario                                                                      | Version 2                                                                                                                                                                                                                      | Urteil                                                     |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| S1  | WebSocket fällt aus, HTTP geht weiter, Tab wird vor dem Reconnect geschlossen | Die Projektion bekommt den Text nicht mehr (I1), es gibt keinen irreführenden Zwischenstand. Der Text selbst ist verloren wie heute, aber der Browser warnt vor dem Schließen und der Balken sagt die Wahrheit (4.3, Punkt 5). | Abweichung gelöst, Verlust bleibt, ausdrücklich nicht Teil |
| S2  | Collab-Aufbau scheitert, Editor schreibt still lokal                          | Phase `unavailable`, `connecting` mit Zeitablauf, `denied`, `load-failed`: in allen Fällen schreibgeschützt mit Hinweis (I4).                                                                                                  | gelöst                                                     |
| S3  | Ein veralteter Tab sendet spät                                                | Der Text wird verworfen. Ohne Änderung der Projektion seit dem letzten Lauf passiert nichts.                                                                                                                                   | gelöst                                                     |
| S4  | Zwei Tabs oder vertauschte Requests                                           | Alle Saves schreiben denselben Yjs-Stand unter Mutex und Zeilensperre. Die Reihenfolge ist egal, die Projektion springt nicht.                                                                                                 | gelöst                                                     |
| S5  | Unterschiedliche JSON-Form von Editor und Yjs-Projektion                      | Die Spalte wird für kollaborative Dokumente nur noch aus Yjs geschrieben. Altbestand in Editor-Form zählt dank `bodiesEqual` nicht als Änderung und wird erst bei der nächsten echten Änderung umgeschrieben.                  | gelöst                                                     |

## 6. Risiken R1 bis R7, neu bewertet

| Nr. | Risiko (Version 1)                                             | Version 2                                                                                                                                                                                                                                                                  | Urteil                          |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| R1  | Save kommt vor dem Store, Backlinks aus der Spalte wären alt   | Der Save schreibt Zustand und Projektion selbst aus dem geladenen Dokument und rechnet Backlinks darauf, in derselben Transaktion.                                                                                                                                         | gelöst                          |
| R2  | Neues leeres Dokument hat noch keine Zeile                     | Die Zeile entsteht beim Laden (A4).                                                                                                                                                                                                                                        | gelöst                          |
| R3  | Geladenes Dokument ist nach Ladefehler leer                    | Es gibt kein geladenes Dokument mehr nach einem Ladefehler (A1), einschließlich Größengrenze, Papierkorb und fehlendem Dokument (D2).                                                                                                                                      | gelöst                          |
| R4  | Prüfung und Schreiben nicht in einer Transaktion               | Prüfung nach der Zeilensperre in derselben Transaktion; das Laden nimmt dieselbe Sperre.                                                                                                                                                                                   | gelöst                          |
| R5  | Fehlzuordnung: passiver Tab schreibt fremde Änderungen sich zu | Bleibt. Ein verbundener passiver Tab sendet weiter einen Save, wenn fremde Änderungen ankommen, und bekommt dann `lastModifiedById` und Punkte. Neu ist nur: Getrennte und veraltete Tabs lösen nichts mehr aus. Folge-Issue: nur lokale Transaktionen lösen den Save aus. | bleibt, ausdrücklich nicht Teil |
| R6  | Mehrere App-Instanzen                                          | Bleibt. `saveMutex` und `hocuspocus.documents` sind prozesslokal. Die Zeilensperre hielte I1 auch bei mehreren Instanzen, der Schnappschuss aber käme nur aus einer. Bei horizontaler Skalierung neu bewerten.                                                             | bleibt, ausdrücklich nicht Teil |
| R7  | Zustand über dem Größenlimit                                   | Entschärft: Bei `too_large` schreibt niemand mehr die Projektion, sie läuft dem Zustand also nicht davon. Der Zustand selbst geht beim Entladen weiter verloren. Folge-Issue: Nutzer warnen, bevor das Limit erreicht ist.                                                 | teilweise, Rest nicht Teil      |

Neue Risiken aus Version 2:

| Nr. | Risiko                                                                                                                                                                                                                   | Umgang                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R8  | Der HTTP-Save überholt das Yjs-Update desselben Tastendrucks (langsamer Socket). Der Schnappschuss enthält ihn noch nicht, die Nebenwirkungen laufen erst beim nächsten Save. Kommt keiner, bleibt ein Mention-Ping aus. | Der spätere Store erhöht `body_version`, der nächste Save von irgendwem holt nach. Vollständig zu schließen nur mit Option a (Signal statt Text, nach bestätigtem Sync). Nicht Teil. |
| R9  | Ein Dokument, das sich nicht umwandeln lässt, ist nicht mehr zu öffnen. Bisher öffnete es sich leer.                                                                                                                     | Gewollt, das ist A1. Vor dem Deploy prüfen (Abschnitt 14), danach `collab.loadInitialState` im Error-Tracker beobachten. Der Inhalt bleibt lesbar (Export, Share, MCP).              |
| R10 | Jeder Save eines geladenen Dokuments bildet einen Schnappschuss und vergleicht ihn mit der Spalte. Bei sehr großen Dokumenten und vielen Tabs kostet das Rechenzeit unter der Mutex.                                     | Schreiben nur bei Änderung. Der heutige Save vergleicht und schreibt bei jedem Aufruf. Nicht gemessen (Abschnitt 17).                                                                |
| R11 | Benachrichtigungen laufen nach dem Commit und nicht transaktional. Stirbt der Prozess dazwischen, sind die Marken gesetzt, die Pings aber nicht verschickt.                                                              | Besteht heute genauso. Nicht Teil.                                                                                                                                                   |
| R12 | Die Historie (`captureEditorUpdate`) liest das geladene Dokument nach der Transaktion und kann dem gespeicherten Zustand um wenige Millisekunden voraus sein.                                                            | Besteht heute genauso (B6). Nicht Teil.                                                                                                                                              |

## 7. Was sich für Nutzer ändert

- Beim Öffnen ist ein Dokument schreibgeschützt, bis die Live-Verbindung steht. Wie lange das
  im Normalfall dauert, ist nicht gemessen (Abschnitt 17).
- Lässt das Netz keine WebSockets durch, bleibt das Dokument lesbar und schreibgeschützt, mit
  Hinweis. Bisher konnte man tippen und verlor alles.
- Bei getrennter Verbindung steht der getippte Text nicht mehr vorübergehend in Export und Suche.
  Der Browser warnt beim Schließen, solange Änderungen nicht übertragen sind.
- Erwähnungen im Editor benachrichtigen die erwähnte Person (bisher nie, D1).
- `revision`, Punkte, Webhook und Benachrichtigungen entstehen nur noch bei echter Änderung.
  Revisionsnummern steigen dadurch langsamer als bisher.

## 8. Herunterfahren

Heute (B8, B9, D3): `gracefulShutdown` wartet auf `httpServer.close`. Einzelversuch auf diesem
Rechner (Node 26.7.0, `http.createServer`, ein Socket nach `upgrade` offen gehalten): Der Callback
von `close` war nach 3 Sekunden nicht gelaufen. Das Produktionsabbild nutzt `node:24-alpine`
(`Dockerfile`); dort nicht nachgestellt. Folgt man dem Versuch, endet ein Deploy mit offenem
Editor-Tab nach `SHUTDOWN_TIMEOUT_MS` (60 Sekunden) im harten Abbruch. In dieser Wartezeit laufen
die entprellten Stores normal weiter, verloren ist nur, was in den letzten Sekunden vor dem
Abbruch getippt wurde und in keinem Tab mehr offen ist.

Version 2:

- Neues Modul `collaboration/collab-shutdown.ts`, Funktion `shutdownCollaboration(timeoutMs)`:
    1. Merker setzen; `handleCollabUpgrade` weist neue Upgrades danach mit 503 ab.
    2. `hocuspocus.closeConnections()`: Alle Sockets bekommen `ResetConnection`. Die Clients
       verbinden sich später mit der neuen Instanz und gleichen dabei in beide Richtungen ab.
    3. Für jedes geladene Dokument, das nicht mehr lädt: Steht ein Store aus
       (`debouncer.isDebounced('onStoreDocument-' + name)`), ihn mit `debouncer.executeNow`
       auslösen und die zurückgegebene Promise sammeln. `flushPendingStores()` wird nicht benutzt,
       weil es diese Promises verwirft (B8).
    4. Auf alle gesammelten Promises warten, danach je Dokument auf
       `saveMutex.waitForUnlock()` (laufende Stores und Saves).
    5. Schritte 3 und 4 einmal wiederholen (Updates, die zwischen Schritt 2 und 3 noch ankamen).
    6. Bleiben danach Dokumente geladen (Store gescheitert), deren Anzahl als Fehler loggen.
       Insgesamt höchstens `timeoutMs` (Vorgabe 15 Sekunden von den 60).
- `src/hooks.server.ts` stellt die Funktion als `globalThis.__collabShutdown` bereit, nach dem
  Muster von `__gracefulShutdown`.
- `server.js` `gracefulShutdown` ruft `__collabShutdown` **vor** `httpServer.close` auf. Dadurch
  hängt das Leeren nicht an der Blockade aus D3, und die Collab-Sockets sind zu, wenn
  `httpServer.close` wartet.
- Absturz, SIGKILL, OOM: kein Leeren möglich. Zustand und Projektion bleiben trotzdem ein
  zusammengehöriges Paar, weil sie nur gemeinsam geschrieben werden (I1). Verloren sind höchstens
  Änderungen seit dem letzten Store oder Save, und nur, wenn kein Tab sie mehr hält. Weil der Save
  jetzt selbst schreibt, ist dieses Fenster im Normalfall etwa 1 Sekunde statt bis zu 10.
- Nicht Teil: dass `httpServer.close` wegen SSE-Verbindungen weiter hängen kann und der
  Worker-Abbau dann nicht läuft (D3). Das ist ein eigener Befund, Folge-Issue.

## 9. Was vom Branch `fix/editor-save-yjs` bleibt, was umgebaut wird

Der Branch hat drei Commits (acf84f6, 846fd1b, a4f1854) auf der Basis 4f9a396. `dev` ist seither
in den berührten Dateien nur in `messages/*.json` weitergelaufen; ein Rebase sollte bis auf diese
beiden Dateien konfliktfrei sein.

| Teil des Branches                                                        | Urteil   | Was geschieht                                                                                                                                              |
| ------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `editor-save.ts`: Ort, Name `saveEditorBody`, Option `server` für Tests  | bleibt   | Gerüst übernehmen.                                                                                                                                         |
| `editor-save.ts`: Prüfung `hasCollabState` vor der Transaktion           | umbauen  | Prüfung nach der Zeilensperre in der Transaktion (4.5, Schritt 5).                                                                                         |
| `editor-save.ts`: Projektion aus dem geladenen Dokument ohne Zustand     | umbauen  | `snapshotYDoc` plus `writeBodySnapshot` unter `saveMutex`.                                                                                                 |
| `editor-save.ts`: `recordContentUpdate` bei jedem Save                   | umbauen  | Nur bei Fälligkeit; Rückgabe `newMentionUserIds` statt `content`.                                                                                          |
| Route: Aufruf von `saveEditorBody`                                       | bleibt   | Dazu alle Nebenwirkungen hinter `contentChanged`, Mentions aus der Rückgabe.                                                                               |
| `services/documents.ts`: Export von `stableStringify`                    | entfällt | Zieht nach `services/body-equality.ts`.                                                                                                                    |
| Kommentare in `hocuspocus.ts`, `documents.ts`, `collaboration/CLAUDE.md` | bleibt   | Übernehmen und an Version 2 anpassen (ein Schreiber, Sperrregeln aus 4.1).                                                                                 |
| `CollabUnavailableNotice.svelte`, Text `editor_collab_unavailable`       | bleibt   | Bekommt eine Eigenschaft für die Art des Hinweises (Aufbau gescheitert, Zeitablauf, Ladefehler, Sitzung beendet).                                          |
| `Editor.svelte`: `collabFailed`                                          | umbauen  | Geht in der Phase aus 4.3 auf.                                                                                                                             |
| Integrationstests (7)                                                    | umbauen  | Fälle bleiben, Erwartungen ändern sich: Zustand wird mitgeschrieben, unveränderter Save erhöht `revision` nicht. Mention-Test auf `user:<uuid>` umstellen. |
| E2E-Test „stale HTTP save“ mit `@smoke`                                  | bleibt   | Unverändert gültig.                                                                                                                                        |
| `makeTestCollabServer`                                                   | umbauen  | Ruft `storeCollabDocument` statt eines Nachbaus (D7).                                                                                                      |

## 10. Migration

Eine handgeschriebene Migration, nie `drizzle-kit generate`:

- Datei `src/lib/server/db/migrations/0104_document_effects_baseline.sql`, Eintrag von Hand in
  `meta/_journal.json` (`idx` 90, `tag` wie Dateiname, `when` größer als 1795262400000).
- Inhalt, Anweisungen getrennt mit `--> statement-breakpoint` wie in
  `0093_attachments_unreferenced_since.sql`:
    1. `ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "effects_body_version" integer DEFAULT 0 NOT NULL;`
    2. `ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "mention_baseline" uuid[];`
    3. `UPDATE "documents" SET "effects_body_version" = "body_version" WHERE "effects_body_version" <> "body_version";`
- Schema von Hand: `db/schema/documents.ts` bekommt `effectsBodyVersion` und `mentionBaseline`
  (`uuid('mention_baseline').array()`).
- Schritt 3 setzt die Marke für alle Bestandsdokumente auf „Nebenwirkungen sind gelaufen“. Ohne
  ihn bekäme jedes Dokument beim ersten Save einmal Nebenwirkungen ohne Änderung.
- `mention_baseline` bleibt für Bestandsdokumente `NULL` und wird beim ersten Schreiben gefüllt
  (4.5). Keine Datenmigration über den Inhalt.
- `yjs_documents` bleibt unverändert. Zeilen für leere Dokumente entstehen zur Laufzeit.

## 11. Rückweg

- Code: die Commits aus Abschnitt 13 zurücknehmen. Jeder ist einzeln rücknehmbar, in umgekehrter
  Reihenfolge.
- Datenbank: Die Migration ist additiv. Die beiden Spalten bleiben nach einem Rückweg ungenutzt
  liegen, kein `DOWN` nötig.
- Daten: Zeilen in `yjs_documents` für leere Dokumente bleiben. Alter Code kommt damit zurecht
  (er lädt den leeren Zustand); der Alt-Schreibpfad des eigenständigen MCP-Prozesses verweigert
  für diese Dokumente weiter das Schreiben.
- Nach einem Rückweg schreibt der HTTP-Save wieder den Text des Clients; die alten Abweichungen
  können wieder entstehen. Wird Version 2 später erneut ausgerollt, vorher Schritt 3 der Migration
  von Hand wiederholen, sonst laufen einmal je Dokument Nebenwirkungen ohne Änderung.

## 12. Testplan

Reihenfolge je Commit: erst der Test, der rot ist, dann der Code. Die Integrationstests laufen
über `useTestTransaction` und `makeTestCollabServer` auf **einer** Datenbankverbindung. Dort
dürfen zwei Transaktionen nie verschachtelt laufen; das stellt die `saveMutex` sicher und ist
selbst ein Prüfpunkt (ein Test ohne Mutex würde Savepoints durcheinanderbringen).

Integration (Vitest, Datenbank):

| Nr. | Test                                                                                                                                                       | Auflage |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| T1  | Laden mit Inhalt, den das Schema ablehnt: `loadCollabInitialState` wirft `CollabLoadError('document-load-failed')`, keine Zeile in `yjs_documents`.        | A1      |
| T2  | Derselbe Fall über `openDirectConnection`: Die Promise wird abgelehnt, `hocuspocus.documents` ist leer, die Spalte unverändert.                            | A1      |
| T3  | Laden eines Dokuments im Papierkorb und eines fehlenden Dokuments: wirft `document-not-found`, kein leeres Dokument im Speicher.                           | A1      |
| T4  | Zustand über der Größengrenze beim ersten Laden: wirft, keine Zeile.                                                                                       | A1      |
| T5  | Laden mit `content IS NULL`: Zeile mit leerem Zustand entsteht; zweites Laden liefert sie unverändert.                                                     | A4      |
| T6  | `saveDocumentContent` auf ein Dokument mit Zeile wirft `DocumentIsCollaborativeError`; der Alt-Schreibpfad liefert `COLLABORATIVE`.                        | A4      |
| T7  | Neues leeres Dokument, geladen, Save mit Client-Text: Spalte bleibt leer, Zustand unverändert (der Fall R2).                                               | A4      |
| T8  | Geladenes Dokument ist der Spalte voraus: Save schreibt Zustand **und** Projektion; der gespeicherte Zustand ergibt dekodiert genau die Spalte.            | A3      |
| T9  | Store-Hook: Zustand und Projektion in einer Transaktion. Scheitert `persistContent` (erzwungen), steht auch der Zustand nicht in der Tabelle.              | A3      |
| T10 | Store-Hook mit unveränderter Projektion: `body_version` steigt nicht.                                                                                      | A5      |
| T11 | Veralteter Client-Text auf geladenem und auf nicht geladenem Dokument: Spalte, Zustand, `revision`, `body_version` unverändert, `contentChanged` falsch.   | A3, A5  |
| T12 | Mirror schreibt vor dem Save: Der Save meldet `contentChanged`, erhöht `revision` genau einmal, ein zweiter Save tut nichts.                               | A5      |
| T13 | Mention `user:<uuid>` im Yjs-Inhalt, Mirror schreibt zuerst: Der Save liefert die Person genau einmal in `newMentionUserIds`, der nächste Save nicht mehr. | A5      |
| T14 | Bestandsdokument mit Mention und `mention_baseline IS NULL`: erster Save nach einer anderen Änderung liefert keine Mention.                                | A5      |
| T15 | Port-Schreibzugriff, danach Editor-Save ohne weitere Änderung: keine zweite `revision`.                                                                    | A5      |
| T16 | Dokument ohne Zeile: Save schreibt den Client-Text wie bisher; identischer zweiter Save erhöht `revision` nicht.                                           | A5      |
| T17 | Rechte: Save ohne Schreibrecht wirft `AccessDeniedError`; Papierkorb ergibt `null`. (Aus dem Branch.)                                                      | alle    |
| T18 | Port und Store nacheinander auf demselben Dokument: keine Verklemmung, Zustand und Spalte passen danach zusammen.                                          | A3      |
| T19 | `shutdownCollaboration`: ausstehender Store ist nach der Rückkehr geschrieben, Verbindungen sind zu, neues Upgrade wird abgewiesen.                        | A3      |

Einheitentests: `extractMentionUserIds` mit `user:<uuid>`, nackter UUID, `doc:<uuid>` und Müll;
`bodiesEqual` mit Editor-Form gegen Yjs-Form (explizite `null`-Attribute, leere Container,
Schlüsselreihenfolge) und mit echten Textunterschieden; `collab-phase` als Zustandsautomat
(Übergänge, Zeitablauf mit falschen Timern, `denied` nach `synced`).

Client (Vitest mit gefälschtem Provider, soweit `collaboration-provider.ts` das erlaubt):
`authenticationFailed` mit `document-load-failed` ergibt `onLoadFailed` und trennt den Provider;
ohne Grund ergibt `onDenied`; nach dem Sync führt `authenticationFailed` weiter zu einem Hook.

E2E (Playwright 1.65, `page.routeWebSocket` ist verfügbar):

| Nr. | Test                                                                                                                                                                  | Auflage |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| E1  | Bestehend: veralteter HTTP-Save überschreibt den Text nicht (`@smoke`).                                                                                               | A3      |
| E2  | `/collab` wird blockiert: Editor ist `contenteditable="false"`, Tippen ändert nichts, nach 10 Sekunden steht der Hinweis, Export zeigt den alten Text.                | A2      |
| E3  | `/collab` wird erst verzögert, dann durchgelassen: Editor wird editierbar, Hinweis verschwindet, Getipptes steht nach Neuladen da.                                    | A2      |
| E4  | Nach dem Sync Socket schließen und blockieren: Tippen geht, Balken „Offline“ steht, Export zeigt den neuen Text nicht; nach Freigabe steht er in Export und Neuladen. | A2, A3  |
| E5  | Vorlagen-Editor: tippen und speichern geht ohne Collab. Share-Ansicht: rendert, nicht editierbar.                                                                     | A2      |
| E6  | Zwei Nutzer, A erwähnt B: B hat genau eine Benachrichtigung vom Typ `mention`. Mit eigenem Konto, nicht dem von Sebastian (ein Login beendet andere Sitzungen).       | A5      |

Nicht automatisiert, von Hand vor der Freigabe: Ladefehler im Browser (Dokument mit absichtlich
ungültigem Inhalt in der Testdatenbank), Ansicht auf 375 Pixel für alle neuen Hinweise, SIGTERM
auf den laufenden Container mit offenem Tab und Blick ins Log.

## 13. Reihenfolge der Umsetzung

Atomare Commits auf `dev`, jeder für sich grün (`yarn lint`, Typprüfung, betroffene Tests). Vorab:
`fix/editor-save-yjs` auf `dev` rebasen, die drei Commits dienen als Ausgangspunkt für 7 und 10.

| Nr. | Commit                                                                                                                                      | Auflage |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| 1   | `fix(mentions): recognise user:<uuid> mention ids` (Test, dann `extractMentionUserIds`)                                                     | A5      |
| 2   | `refactor(documents): move body equality into its own module` (`bodiesEqual`, `stableStringify` zieht um, keine Verhaltensänderung)         | A5      |
| 3   | `refactor(collab): extract load and store hooks from hocuspocus.ts` (`collab-load.ts`, `collab-store.ts`, Test-Server ruft den echten Hook) | D7      |
| 4   | `fix(collab): fail the load instead of loading an empty document` (Transaktion, `CollabLoadError`, T1 bis T4)                               | A1      |
| 5   | `fix(collab): create the Yjs row on first load, also for empty documents` (T5, T7)                                                          | A4      |
| 6   | `fix(collab): write Yjs state and projection in one transaction` (`snapshotYDoc`, `writeBodySnapshot`, Store-Hook, T9, T10)                 | A3      |
| 7   | `fix(collab): take the store lock and the row lock in the body command port` (T18)                                                          | A3      |
| 8   | `fix(documents): refuse the legacy body write once a Yjs row exists` (`saveDocumentContent`, T6)                                            | A4      |
| 9   | `feat(db): add effects baseline columns to documents` (Migration 0104, Schema, `recordContentUpdate` setzt die Marken)                      | A5      |
| 10  | `fix(collab): discard the editor's HTTP body and run side effects only on change` (`saveEditorBody`, Route, T8, T11 bis T17)                | A3, A5  |
| 11  | `fix(collab): flush and close collaboration before shutdown` (`collab-shutdown.ts`, `hooks.server.ts`, `server.js`, T19)                    | A3      |
| 12  | `fix(editor): surface a failed document load` (Provider, Hook `onLoadFailed`, Hinweis)                                                      | A1      |
| 13  | `fix(editor): keep the editor read-only until the first sync` (`collab-phase`, `collabGate`, Zeitablauf, E2, E3, E5)                        | A2      |
| 14  | `fix(editor): handle a rejected reconnect and warn about unsynced changes` (D6, `beforeunload`, Speicheranzeige, Text `ui_offline`, E4)     | A2      |
| 15  | `test(e2e): mention notification from the editor` (E6)                                                                                      | A5      |
| 16  | `docs: WebSocket is required for editing` (`DEPLOYMENT.md`, `KNOWN_LIMITATIONS*.md`, `collaboration/CLAUDE.md`)                             | A2      |

Abhängigkeiten: 4 vor 5; 6 vor 7 und 10; 9 vor 10; 12 setzt 4 voraus. Die Commits 1 bis 11 sind
reine Serveränderungen und wirken auch gegen alte, noch offene Tabs. Commit 10 darf nicht ohne 4
und 13 ausgerollt werden: Sobald der Server den Client-Text verwirft, ist der Schreibschutz ohne
Sync die einzige Sicherung gegen stilles Tippen ins Leere. Alles geht deshalb in einem Release
hinaus.

## 14. Auswirkungen auf bestehende Installationen und Daten

- Vor dem Deploy: `scripts/collab-divergence-report.mjs` laufen lassen und das Ergebnis
  aufbewahren. Bestehende Abweichungen heilt Version 2 nicht rückwirkend; für sie gilt weiter:
  Der Yjs-Zustand gewinnt beim nächsten Öffnen.
- Vor dem Deploy, wegen R9: Dokumente zählen, die noch keine Zeile haben und deren Inhalt kein
  ProseMirror-Dokument ist:
  `SELECT count(*) FROM documents d LEFT JOIN yjs_documents y ON y.document_id = d.id WHERE y.document_id IS NULL AND d.deleted_at IS NULL AND d.content IS NOT NULL AND d.content->>'type' IS DISTINCT FROM 'doc';`
  Erwartet ist 0. Treffer vor dem Deploy ansehen. Die Abfrage findet nur grobe Fälle, nicht jeden
  Inhalt, den das Schema ablehnt.
- Migration 0104 läuft beim Start über `run-migrations.mjs`. Das `UPDATE` fasst jede Zeile in
  `documents` einmal an; bei den üblichen Größen selbst gehosteter Instanzen unkritisch.
- Offene Tabs mit altem Client nach dem Deploy: Ihr Save wird serverseitig entschärft. Ihnen
  fehlt der Schreibschutz vor dem Sync, bis sie neu laden. Der Deploy trennt ihre Sockets; der
  alte Client verbindet sich neu und arbeitet weiter.
- Nach dem Deploy: Skript erneut laufen lassen. Neue Abweichungen der Art „Spalte neuer als
  Zustand“ darf es nicht mehr geben. Im Error-Tracker auf `collab.loadInitialState` achten.
- `revision` steigt langsamer. Wer `revision` extern als Änderungszähler liest, sieht weniger
  Sprünge. `body_version` steigt ebenfalls nur noch bei echter Änderung; für MCP-Clients mit
  `expectedBodyVersion` bedeutet das weniger unnötige Konflikte.
- Der eigenständige MCP-Prozess ohne `ORIMORA_API_URL` verweigert jetzt auch leere, einmal
  geöffnete Dokumente (4.4).

## 15. Nicht Teil

- Option a als Endzustand (Client sendet ein Signal statt Text, Nebenwirkungen im Store-Hook).
- Lokale Dauerspeicherung im Browser (`y-indexeddb`) und damit der Verlust in S1.
- Zuordnung der Nebenwirkungen zum tatsächlichen Autor (R5).
- Mehrere App-Instanzen (R6), Verhalten über dem Größenlimit (R7), transaktionale
  Benachrichtigungen (R11), Gleichlauf der Historie (R12).
- Die Blockade von `httpServer.close` durch SSE-Verbindungen und der dadurch ausbleibende
  Worker-Abbau (D3).
- Übertragung eines Yjs-Updates per HTTP statt JSON (Vorschlag „Phase 2“ der ersten Kritik).
- Schließen der Collab-Verbindungen, wenn ein Dokument in den Papierkorb wandert. Version 2
  schreibt für solche Dokumente nichts mehr (`gone`); Tastendrücke nach dem Löschen gehen verloren.

## 16. Entscheidungen zur Freigabe

| Nr. | Frage                                                                                                    | Vorschlag                                                          |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| E1  | Zwei neue Spalten in `documents` für die Marken (Migration 0104)?                                        | Ja. Ohne eigene Marke ist die Mention-Lücke nicht zu schließen.    |
| E2  | Korrektur der Mention-Erkennung mit ausrollen? Folge: Erwähnungen im Editor benachrichtigen erstmals.    | Ja. Sonst ist die Hälfte von A5 wirkungslos.                       |
| E3  | Weitertippen bei Verbindungsabbruch nach dem Sync erlauben, mit Warnung beim Schließen, ohne Zeitgrenze? | Ja. Alternative: nach 60 Sekunden ohne Verbindung schreibschützen. |
| E4  | Port in diesem Zug unter `saveMutex` und Zeilensperre stellen (Commit 7)?                                | Ja. Sonst droht eine Verklemmung mit der neuen Sperrreihenfolge.   |
| E5  | Dokumente im Papierkorb: Store schreibt weder Zustand noch Projektion?                                   | Ja. Beides oder nichts; „nichts“ ändert `persistContent` nicht.    |

## 17. Offene Punkte

Nicht geprüft oder nicht prüfbar, ohne den Code zu ändern oder die App zu starten:

1. Kein Teil von Version 2 ist gebaut oder gelaufen. Alle Aussagen über das Verhalten nach der
   Änderung sind Entwurf.
2. `http.Server.close` mit offenem Upgrade-Socket: nur als Einzelversuch auf Node 26.7.0, nicht
   auf Node 24 und nicht mit dem echten `server.js`.
3. Hocuspocus ist als `^4.0.0` eingetragen, `yarn.lock` hält 4.9.0. Das Verhalten beim Wurf im
   Laden (B2) ist nur für 4.9.0 gelesen. T2 hält es fest; ein Paket-Update kann es ändern.
4. `debouncer`, `saveMutex` und der Schlüssel `onStoreDocument-<name>` sind öffentliche Felder,
   aber keine dokumentierte Schnittstelle von Hocuspocus. `flushPendingStores` selbst benutzt
   denselben Schlüssel.
5. Echte Nebenläufigkeit (zwei Datenbankverbindungen: Laden gegen Alt-Schreibpfad, Port gegen
   Store) lässt sich mit `useTestTransaction` nicht prüfen. Ob es einen Helfer für Tests mit
   zwei festgeschriebenen Verbindungen gibt, ist nicht ermittelt. T18 prüft nur die Abfolge.
6. Dass Tiptap `onUpdate` auch für fremde Yjs-Änderungen und für die erste Übernahme nach dem
   Sync auslöst (Grundlage von R5 und der Aussage „jeder Tab sendet“), ist aus dem Verhalten der
   Bibliotheken geschlossen und aus Version 1 übernommen, hier nicht im Browser nachgestellt.
7. Ob `collabGate` die erste Transaktion der Yjs-Plugins durchlässt, hängt daran, dass das Tor
   vor `registerPlugin` geöffnet wird. E3 prüft das; vorher ist es Annahme.
8. Ob es Bestandsdokumente gibt, deren Inhalt sich nicht umwandeln lässt, zeigt erst die Abfrage
   aus Abschnitt 14 auf der echten Datenbank, und auch die nur grob.
9. Rechenzeit von Schnappschuss und Vergleich bei großen Dokumenten (R10): nicht gemessen.
10. Ob `awardPoints` eine eigene Abklingzeit hat, ist nicht gelesen. Version 2 verlässt sich nicht
    darauf.
11. Erreichbarkeit des leeren Ladens für Dokumente im Papierkorb über die Oberfläche: Die Seite
    antwortet mit 410 (`routes/(app)/doc/[id]/+page.server.ts`). Serverseitig ist der Weg mit
    einer selbst gebauten Socket-Verbindung offen (D2); im Browser nicht nachgestellt.
12. Welche Seite der Doku-Site unter `docs/` den WebSocket-Hinweis zusätzlich braucht, ist nicht
    ermittelt.
13. Die Nummer „PR #64“ stammt aus Version 1 und wurde nicht gegen GitHub geprüft.
14. Wie MCP-Werkzeuge und REST v1 einen `CollabLoadError` aus dem Port nach außen abbilden, ist
    nicht gelesen.
15. Die Zeit vom Öffnen bis zum ersten Sync im Normalbetrieb ist nicht gemessen. Sie bestimmt,
    wie spürbar der Schreibschutz beim Öffnen ist und ob 10 Sekunden für den Hinweis passen.
16. Die Dauer von `closeConnections` bis zum tatsächlichen Schließen der Sockets (Close-Handshake
    von `ws`) und damit die Vorgabe von 15 Sekunden ist geschätzt.

## 18. Zweite Kritik (2026-11-23, unabhängiger Gutachter, gegen Code und Bibliotheken gelesen)

Urteil: **mit Auflagen freigeben.** Die Richtung trägt, die meisten Aussagen über den Code stimmen.
Vier Befunde der Stufe hoch müssen vor dem Bau ins Design. Ausgeführt wurde nichts.

| Nr. | Schwere | Befund                                                                                                                                                                                                | Geforderte Änderung                                                                                                                                |
| --- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Z1  | hoch    | Gemeinsame Transaktion (4.5, T9): Lässt sich die Projektion dauerhaft nicht schreiben (Volltextindex über 1 MB, NUL-Zeichen), wird auch der Yjs-Zustand nie mehr gespeichert. Heute wird er es.       | Scheitert die Transaktion, den Zustand allein schreiben und `fatal` melden. Regel: Projektion nie ohne Zustand, Zustand notfalls allein.           |
| Z2  | hoch    | `SELECT … FOR UPDATE` auf `documents` (4.1) kollidiert mit Fremdschlüssel-Inserts (Backlinks, Kommentare, Historie). Zwei Dokumente, die sich gegenseitig verlinken, verklemmen sich beim Speichern.  | Überall `FOR NO KEY UPDATE`, dazu `lock_timeout` in den Transaktionen unter der Mutex.                                                             |
| Z3  | hoch    | Herunterfahren (8): `closeConnections()` schließt keine Sockets, `httpServer.close` hängt weiter. Die Abfolge über `debouncer` kann einen Store verpassen. T19 wäre trotzdem grün.                    | Sockets selbst schließen, `flushPendingStores()`, mit Zeitgrenze warten, bis kein Dokument mehr geladen ist. Test gegen echte Sockets.             |
| Z4  | hoch    | Rechte werden auf „nur lesen“ gesenkt, der Tab verbindet sich neu: Der Editor bleibt editierbar, der Server verwirft jedes Update. Das Phasenmodell kennt den Fall nicht.                             | Ereignis `authenticated` auswerten; Scope `readonly` führt in eine schreibgeschützte Phase mit Hinweis.                                            |
| Z5  | mittel  | Jeder Fehler ohne Grund wird beim Client zu „keine Berechtigung“ (Drosselung hinter einer NAT, kurzer Datenbankfehler). Als Endzustand nach dem Sync löscht „Neu laden“ offline Getipptes.            | Fehler im Laden einwickeln; nach dem Sync kein Endzustand, sondern „Erneut verbinden“ mit behaltenem Y.Doc.                                        |
| Z6  | mittel  | Ein nicht umwandelbares Dokument ist dauerhaft nicht bearbeitbar und über keinen Weg im Prozess reparierbar; MCP und REST melden 503, Agenten wiederholen.                                            | Vorab-Skript über alle Dokumente ohne Zeile, Betreiberweg (Voll-Ersetzen über den Alt-Schreibpfad), Domänenfehler 409/422 statt 503.               |
| Z7  | mittel  | `mention_baseline` im Port: Schreibt MCP zwischen Tippen und Save, entfällt der Ping; umgekehrt doppelte Revision und doppelter Webhook.                                                              | Mention-Strecke abtrennen (eigenes Issue) oder der Port setzt die Basis nicht.                                                                     |
| Z8  | mittel  | Testplan: I1 und I2 sind mit einer Verbindung nicht prüfbar; E2, E3, T9, T18, T19 können trotz Fehler grün sein.                                                                                      | Test mit zwei festgeschriebenen Verbindungen; Befehl über `editor.commands` in Phase `connecting`; Dokument, dessen Zustand der Spalte voraus ist. |
| Z9  | niedrig | Delta-Protokoll des Ports vor der Mutex gebildet; `ON CONFLICT DO NOTHING` gibt den eigenen statt des gespeicherten Zustands zurück; `bodiesEqual(null, leer)` nicht festgelegt; Hocuspocus als `^4`. | Unter der Mutex bilden; gespeicherte Zeile zurückgeben; Gleichheit festlegen und testen; Version pinnen plus Vertragstest oder eigene Mutex.       |

Empfehlung zum Umfang: Mention-Strecke abtrennen (Verhaltenswechsel, kein Datenverlust-Fix),
Herunterfahren auf die kleine Variante aus Z3 kürzen, A1, A2, A4, den gemeinsamen Schreiber und den
Port unter Mutex behalten.

## Anhang: Historie

### Version 1 (2026-11-22), Vorschlag „Option c, gehärtet“

Geprüfte Optionen: (a) Client sendet keinen Text, Nebenwirkungen im Store-Hook: sauber, großer
Umbau. (b) Server schreibt den HTTP-Text über Yjs: verworfen, ein alter Schnappschuss würde
fremde Zeichen als echte Löschung in den CRDT schreiben. (c) Server verwirft den HTTP-Text für
kollaborative Dokumente: gewählt. (d) Versionsprüfung am Save: heilt S3 und S4, nicht S1 und S2.

Kern von Version 1: Regel 1, der Server verwirft den Text, sobald eine Zeile existiert oder das
Dokument geladen ist, und schreibt die Projektion aus dem geladenen Dokument. Regel 2, der Editor
wird bei gescheitertem Collab-Aufbau schreibgeschützt. Regel 3, das Divergenz-Skript läuft vor
und nach dem Deploy. Version 2 behält die Richtung (Option c) und ersetzt die Bedingung
„geladen“, das Schreiben ohne Zustand und die unbedingten Nebenwirkungen.

### Erste Kritik (2026-11-22, unabhängiger Gutachter), Urteil: mit Auflagen freigeben

| Nr. | Schwere  | Befund (gekürzt)                                                                                    | Auflage                                                                               | In Version 2 |
| --- | -------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------ |
| K1  | kritisch | Gescheiterte Umwandlung lädt das Dokument leer, der erste Tastendruck überschreibt den echten Text. | A1: Ladefehler wirft, `null` nur bei wirklich leerer Spalte.                          | 4.2          |
| K2  | kritisch | Ohne WebSocket bleibt der Editor editierbar und speichert nichts.                                   | A2: schreibgeschützt bis zum ersten Sync, Hinweis nach Zeitablauf, Doku.              | 4.3          |
| H1  | hoch     | Projektion aus dem geladenen Dokument läuft dem gespeicherten Zustand bis zu 10 Sekunden voraus.    | A3: gemeinsam schreiben oder gar nicht; beim Herunterfahren Stores leeren.            | 4.5, 8       |
| H2  | hoch     | Nebenwirkungen feuern ohne Änderung oder gar nicht (Mention nach Mirror).                           | A5: an echte Änderung binden, Mention-Lücke lösen.                                    | 4.5          |
| M1  | mittel   | Save und Store ohne gemeinsame Sperre.                                                              | Mit A3 gelöst.                                                                        | 4.1          |
| M2  | mittel   | „Geladen“ ist als Kriterium brüchig.                                                                | A4: Zeile schon beim ersten Laden, Prüfung als Datenbankbedingung in der Transaktion. | 4.4          |

Zusätzlich genannt: HTTP-Save überträgt ein Yjs-Update statt JSON (Phase 2). Nicht Teil.

### Abgleich mit dem Teil-Fix (PR #64, Branch `fix/editor-save-yjs`)

Der Teil-Fix verwirft den Client-Text, sobald eine Zeile existiert, und macht den Editor im
seltenen `onError`-Fall schreibgeschützt. Offen blieben: neues leeres Dokument (M2), Schreiben
ohne Zustand (H1), Prüfung außerhalb der Transaktion (M1), Nebenwirkungen bei jedem Save (H2),
Ladefehler (K1), nicht erreichbarer WebSocket (K2). Urteil damals: richtiger Teilschritt, wird in
dieser Form nicht gemergt. Was davon bleibt, steht in Abschnitt 9.
