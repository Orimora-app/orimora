# Editor und Yjs, Version 3: ein Schreiber, sauberes Herunterfahren, lokaler Puffer

Stand: 2026-11-26. Status: **Freigegeben am 2026-11-26 (E1 bis E6 wie empfohlen). Umsetzung offen.**
Bezug: Issue #52, PR #64. Unabhängige Prüfungen, die während der Umsetzung fällig werden: Abschnitt 12.

Version 3 ersetzt Version 2 (`2026-11-22-editor-save-yjs-design.md`) und setzt die Stufen 2 und 3
des im Juni freigegebenen Zielbilds um (`2026-06-27-mcp-collab-write-yjs-design.md`, Abschnitt 6).
Geprüft gegen den Stand von `chore/postgres-4` (`c29fbcf`) und die installierten Pakete
`@hocuspocus/server` 4.9.0, `@hocuspocus/provider` 4.9.0, `y-indexeddb` 9.0.12, `yjs` 13.6.33.
Was nicht geprüft ist, steht in Abschnitt 11.

## 1. Was seit Version 2 schon erledigt ist

| Auflage aus Version 2                                | Stand                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| A1 (K1): Ladefehler wirft statt leer zu laden        | erledigt, `collab-load.ts` (`CollabLoadError`)                      |
| A2 (K2): Editor bis zum ersten Sync schreibgeschützt | erledigt, `collab-gate.svelte.ts`, `CollabGateNotice.svelte`        |
| D1: Mention-Erkennung für `user:<uuid>`              | erledigt, `services/mentions.ts`                                    |
| Z6: Prüfung auf nicht umwandelbare Dokumente         | erledigt, `collab-load-check.ts`, Admin-Ansicht                     |
| Divergenz auf Produktion                             | gemessen am 2026-11-25: 184 Dokumente mit Yjs-Zustand, 0 weichen ab |

Offen sind genau die drei Teile dieses Entwurfs.

## 2. Problem heute

Der Dokumenttext hat zwei Speicherorte: `yjs_documents.state` (maßgeblich) und
`documents.content`/`text` (Projektion für Export, Suche, MCP-Lesen, Backlinks).

| Nr. | Befund                                                                                                                                                                                                                                                                     | Beleg                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| P1  | Die Projektion hat drei Schreiber: den Store-Hook, den HTTP-Save des Editors und den Port. Der HTTP-Save schreibt den Text, den ein Browser-Tab sieht, ohne Abgleich mit dem Yjs-Zustand.                                                                                  | `hocuspocus.ts` `store`; `services/documents.ts` `saveDocumentContent`; `document-body-service.ts` |
| P2  | Der Store-Hook schreibt erst den Zustand, dann getrennt und „best effort" die Projektion. Keine gemeinsame Transaktion.                                                                                                                                                    | `hocuspocus.ts` `store`                                                                            |
| P3  | Nebenwirkungen (`revision`, `lastModifiedById`, Backlinks, Punkte, Webhook, Benachrichtigungen, Mention-Pings) hängen am HTTP-Save. Reine Yjs-Änderungen ohne HTTP-Save lösen sie nie aus; ein passiver Tab bekommt fremde Änderungen zugeschrieben.                       | `routes/api/documents.update/+server.ts`                                                           |
| P4  | Beim Herunterfahren wird der Collab-Server nie geleert. `httpServer.close` wartet auf offene WebSockets; mit einem offenen Editor-Tab endet jeder Deploy nach 60 Sekunden im harten Abbruch. Bis zu 10 Sekunden bestätigter Änderungen liegen dann nur im Arbeitsspeicher. | `server.js` `gracefulShutdown`; `hooks.server.ts` `__gracefulShutdown`                             |
| P5  | `Connection.close` von Hocuspocus sendet nur eine Close-Nachricht und entfernt die Verbindung aus dem Dokument. Den WebSocket selbst schließt es nicht.                                                                                                                    | `@hocuspocus/server` `Connection.ts` `close`                                                       |
| P6  | `y-indexeddb` ist installiert, wird aber nicht benutzt. Tippt jemand ohne Verbindung und schließt den Tab, ist der Text weg. Die Speicheranzeige ist eine reine Zeitsteuerung.                                                                                             | `collaboration-provider.ts` (`indexedDb: null`); `Editor.svelte` `triggerSaveIndicator`            |
| P7  | Der Port schreibt ohne `saveMutex`. Sein `conn.disconnect()` löst danach sofort einen Store aus, der parallel schreiben kann.                                                                                                                                              | `document-body-service.ts` `applyBodyCommand`                                                      |

## 3. Ziel

Drei Sätze, jeder am Code widerlegbar:

- **I1, ein Schreiber.** `documents.content`/`text` wird nur von einer Funktion geschrieben, immer
  zusammen mit dem Yjs-Zustand, aus dem es stammt, in einer Transaktion. Der Editor sendet keinen
  Text mehr über HTTP.
- **I2, Nebenwirkungen folgen der Änderung.** Sie laufen genau dann, wenn diese Funktion die
  Projektion geändert hat, und werden den Personen zugeschrieben, die getippt haben.
- **I3, nichts Bestätigtes geht beim Deploy verloren.** Beim Herunterfahren ist jeder geladene
  Zustand gespeichert, bevor der Prozess endet. Was der Server noch nicht hat, liegt im Browser
  auf der Platte, bis es übertragen ist.

## 4. Teil A: ein Schreiber

### 4.1 Entscheidung

Version 2 ließ den HTTP-Save bestehen und machte ihn zum Auslöser. Das brauchte zwei neue
Spalten, eine Fälligkeitslogik und ließ zwei Lücken offen (R5 Fehlzuordnung, R8 Save überholt das
Yjs-Update). Version 3 nimmt die Variante, die im Juni als Zielbild freigegeben wurde: **Der
HTTP-Save für den Text entfällt, die Nebenwirkungen ziehen zum Schreiber.** Das ist weniger Code
als Version 2 und schließt beide Lücken. Möglich ist es, weil die Dokumentseite immer
kollaborativ ist (`+page.server.ts` setzt `collabUrl` unbedingt) und es keine Bestandsdaten gibt,
auf die Rücksicht zu nehmen wäre.

### 4.2 Die eine Funktion

Neues Modul `collaboration/body-commit.ts`:

```ts
commitBody(db, {
	documentId, teamId,
	snapshot,        // { state: Buffer, projected: ProjectedBody }, synchron gebildet
	authors,         // Nutzer-IDs, die seit dem letzten Commit geändert haben; letzter = Hauptautor
	origin,          // 'editor' | 'mcp' | 'rest' | …
}): Promise<BodyCommitResult>
```

Ablauf in **einer** Transaktion:

1. `SET LOCAL lock_timeout` (Vorgabe 5 Sekunden), dann die Zeile in `documents` mit
   `FOR NO KEY UPDATE` sperren. Nicht `FOR UPDATE`: das kollidiert mit Fremdschlüssel-Inserts
   (Backlinks, Kommentare, Historie) und verklemmt zwei Dokumente, die sich gegenseitig verlinken
   (Z2 aus der zweiten Kritik).
2. Zeile fehlt oder liegt im Papierkorb: nichts schreiben, Ergebnis `gone`.
3. Größenprüfung des Zustands: bei Überschreitung nichts schreiben, Ergebnis `too_large`.
4. `changed = !bodiesEqual(zeile.content, snapshot.projected.content)`.
5. Zustand schreiben (`persistYState`), immer.
6. Nur bei `changed`: Projektion schreiben (`persistContent`), `recordContentUpdate` (erhöht
   `revision`, setzt `lastModifiedById` auf den Hauptautor, pflegt Backlinks) und
   `neueMentions = mentions(neu) − mentions(zeile.content)`.

Rückgabe: `{ status, changed, revision, newMentionUserIds }`.

`bodiesEqual` kommt in ein eigenes Modul `services/body-equality.ts` und vergleicht nach
derselben Normalisierung wie das Divergenz-Skript (Schlüssel sortiert, `null`/`undefined` und
leere Container verworfen; `null` gleich leerem Dokument). `stableStringify` zieht dorthin um.

Weil nur diese Funktion die Projektion schreibt, ist der alte Spalteninhalt immer genau der Stand,
für den die Nebenwirkungen zuletzt gelaufen sind. Die Marken `effects_body_version` und
`mention_baseline` aus Version 2 entfallen, ebenso die Migration dafür. `body_version` steigt nur
noch bei echter Änderung (heute bei jedem Store).

**Notausgang (Z1).** Scheitert die Transaktion an etwas anderem als dem Zustand (etwa weil sich
die Projektion nicht schreiben lässt), wird der Zustand allein gespeichert und `fatal` an den
Error-Tracker gemeldet. Regel: Projektion nie ohne Zustand, Zustand notfalls allein. Die
Projektion ist dann älter, nie neuer.

### 4.3 Nebenwirkungen nach dem Commit

Zweite Funktion im selben Modul, `publishBodyChanged(db, result, …)`, läuft nach dem Commit,
außerhalb der Transaktion, nur bei `changed`, und fasst zusammen, was heute in der Route steht:

- Punkte (`awardPoints`) für jeden Autor, mit der bestehenden Abklingzeit aus der Punkteregel.
- Webhook `document.updated.debounced` (`emitDocumentContentUpdated`).
- Benachrichtigung der Leser (`dispatchDocumentUpdatedNotifications`), alle Autoren ausgenommen.
- Mention-Pings für `newMentionUserIds`, wie bisher gegen Teamzugehörigkeit und Leserecht geprüft.
- Punkte-Hinweis an den Browser: Die Antwort des HTTP-Saves gibt es nicht mehr, deshalb sendet
  der Server das Ergebnis als Hocuspocus-Stateless-Nachricht an die Verbindungen des Autors; der
  Client zeigt sie über das bestehende `showGamificationToasts`.

Jeder dieser Schritte ist einzeln abgesichert: ein Fehler wird geloggt und hält die anderen nicht
auf. Stirbt der Prozess zwischen Commit und Versand, fehlen die Benachrichtigungen dieser einen
Änderung. Das ist heute genauso.

### 4.4 Die zwei Aufrufer

**Store-Hook**, neues Modul `collaboration/collab-store.ts`, Funktion `storeCollabDocument`.
`hocuspocus.ts` und der Test-Server (`makeTestCollabServer`) rufen nur noch diese Funktion; der
Nachbau im Test-Helfer entfällt (D7). Ablauf: Module laden, `snapshotYDoc(payload.document)`
(Zustand und Projektion im selben Tick, ohne `await` dazwischen; `payload.state` wird nicht mehr
benutzt), `commitBody`, `publishBodyChanged`, danach wie bisher `captureEditorUpdate`. Der Hook
läuft schon unter `document.saveMutex`.

Autoren: Ein `onChange`-Hook merkt sich je Dokument die Nutzer-IDs der Verbindungen, deren
Updates seit dem letzten Commit eingegangen sind (eine `Map` im Arbeitsspeicher, beim Commit
geleert, beim Entladen verworfen). Updates ohne Nutzerkontext (Port, Server) zählen nicht. Ist die
Menge leer, wird die Projektion trotzdem geschrieben, aber ohne Zuschreibung und ohne Punkte.
Damit bekommt ein passiver Tab nichts mehr zugeschrieben.

**Port** (`applyBodyCommand`): Nach `conn.transact` läuft der Rest unter
`conn.document.saveMutex.runExclusive`. Darin ein frischer `snapshotYDoc` und derselbe
`commitBody` mit dem Aufrufer als einzigem Autor; die Historie (`appendDocumentUpdate`) kommt
weiter in dieselbe Transaktion, das Delta wird unter der Mutex gebildet. Der anschließende Store
aus `conn.disconnect()` findet `changed = false` und löst nichts aus. Ob der Port
`publishBodyChanged` ruft, ist Entscheidung E3.

Sperrregel für beide: erst die Mutex, dann die Transaktion, nie umgekehrt. Wer auf die Mutex
wartet, hält keine Datenbankverbindung.

### 4.5 Was im Client entfällt

- `documentSave.svelte.ts`: `queueContent`, `pendingContent`, der Text in `forceSave` und
  `sendBeacon`. Titel, Emoji und Breite bleiben auf `POST /api/documents.update`.
- `UpdateDocumentSchema` verliert `content` und `text`; die Route lehnt sie ab. `documents.update`
  ist nur vom Editor erreichbar (im Juni geprüft), externe Clients nutzen `PATCH /api/v1/…`.
- `saveDocumentContent` bleibt nur für den Alt-Schreibpfad des eigenständigen MCP-Prozesses und
  bekommt dieselbe Zeilensperre plus die Prüfung „keine Zeile in `yjs_documents`" in der
  Transaktion.
- Strg+S speichert weiter den Titel. Für den Text gibt es nichts zu tun, die Anzeige (Abschnitt
  6.4) zeigt den Stand.

## 5. Teil B: Herunterfahren

Neues Modul `collaboration/collab-shutdown.ts`, Funktion `shutdownCollaboration(timeoutMs)`:

1. Merker setzen. `handleCollabUpgrade` weist neue Upgrades danach mit 503 ab.
2. Alle Sockets des `WebSocketServer` selbst schließen (`wss.clients`, Close-Code 1012 „Service
   Restart"). Nicht `hocuspocus.closeConnections()`, das schließt keine Sockets (P5). Die Clients
   verbinden sich mit der neuen Instanz neu und gleichen in beide Richtungen ab.
3. `hocuspocus.flushPendingStores()` aufrufen. Durch das Schließen der letzten Verbindung löst
   Hocuspocus ausstehende Stores ohnehin sofort aus (`unloadImmediately` ist `true`); der Aufruf
   deckt Dokumente ab, bei denen das nicht greift.
4. Mit Zeitgrenze warten, bis `hocuspocus.getDocumentsCount()` null ist. Ein Dokument wird erst
   entladen, wenn kein Store aussteht, keiner läuft und die Mutex frei ist
   (`shouldUnloadDocument`); „kein Dokument geladen" heißt also „alles gespeichert". Nach 2
   Sekunden ohne Fortschritt Schritt 3 einmal wiederholen.
5. Bleiben Dokumente geladen (Store gescheitert), ihre Anzahl und IDs als Fehler loggen.
   Zeitgrenze: 15 der 60 Sekunden.

Einbindung: `hooks.server.ts` stellt die Funktion als `globalThis.__collabShutdown` bereit.
`server.js` ruft sie **vor** `httpServer.close`. Dadurch sind die Collab-Sockets zu, wenn
`httpServer.close` wartet, und das Speichern hängt nicht an dessen Blockade.

Zusätzlich in `server.js`: Nach `httpServer.close()` wird `httpServer.closeIdleConnections()`
gerufen, und nach einer kurzen Frist `closeAllConnections()`. Sonst halten SSE-Verbindungen (MCP,
AI-Chat) den Server weiter offen und der Worker-Abbau läuft nie. Das war in Version 2 als
Folge-Issue ausgeklammert; es gehört hierher, weil ohne es der saubere Ablauf nach dem Speichern
trotzdem im harten Abbruch endet.

Absturz, SIGKILL, OOM: kein Leeren möglich. Zustand und Projektion bleiben ein zusammengehöriges
Paar (I1). Verloren sind höchstens die letzten 10 Sekunden, und nur, wenn kein Browser sie mehr
hält: Yjs gleicht beim Wiederverbinden zustandsbasiert ab, ein offener Tab oder der lokale Puffer
(Teil C) liefert Fehlendes nach.

## 6. Teil C: lokaler Puffer im Browser

### 6.1 Zweck und Grenze

Der Puffer schützt Änderungen, die den Server noch nicht erreicht haben, vor Tab-Absturz,
Neuladen und versehentlichem Schließen. Er ist **kein Offline-Modus**: Die Regel aus A2 bleibt,
ein Dokument ist erst nach dem ersten Sync mit dem Server editierbar. Öffnet jemand ein Dokument
ohne Verbindung, bleibt es schreibgeschützt.

### 6.2 Ablauf

1. Verbinden und mit dem Server abgleichen wie heute. Erst danach werden die Yjs-Plugins
   registriert.
2. Nach dem ersten Sync `IndexeddbPersistence` öffnen. Liegt dort ein Stand aus einer früheren
   Sitzung, wird er in das Y.Doc gemischt; was dem Server fehlt, geht dabei automatisch hinaus.
3. Ab dann schreibt `y-indexeddb` jede Änderung mit.
4. Aufräumen: Sind alle Änderungen bestätigt (`provider.hasUnsyncedChanges === false`) und liegt
   die letzte lokale Änderung länger als 15 Sekunden zurück (über der Speicherfrist des Servers
   von 10 Sekunden), wird die lokale Datenbank gelöscht, spätestens beim Schließen des Dokuments
   oder beim nächsten Start der App.

Reihenfolge von 1 und 2 ist wesentlich: Würde der lokale Stand vor dem Server-Stand an den Editor
gebunden, wäre das der alte Fehler K1 in neuer Form.

### 6.3 Drei Fallen und ihr Umgang

**Neu angelegter Zustand.** Wird die Zeile in `yjs_documents` gelöscht und aus der Projektion neu
erzeugt (Reparatur, Rücksicherung), hat das Dokument eine neue Yjs-Herkunft. Mischt ein Browser
einen lokalen Stand alter Herkunft hinein, steht der ganze Text doppelt im Dokument. Das Risiko
besteht heute schon für offene Tabs; der Puffer weitet es auf jeden Browser aus, der das Dokument
je offen hatte. Umgang: `yjs_documents` bekommt eine Spalte `generation uuid`, gesetzt beim
Anlegen der Zeile und danach nie geändert. Der Server sendet sie nach dem Verbinden als
Stateless-Nachricht; sie ist Teil des Datenbanknamens. Ein Stand anderer Generation wird nicht
gemischt (E5 regelt, was mit ihm geschieht).

**Mehrere Tabs.** Zwei Tabs desselben Dokuments teilen eine Datenbank. Löscht ein Tab sie beim
Aufräumen, während der andere noch nicht Übertragenes hält, ist dessen Puffer weg. Umgang: Jeder
Tab hält, solange das Dokument offen ist, eine geteilte Web-Lock (`navigator.locks`) auf den
Datenbanknamen. Gelöscht wird nur unter exklusiver Lock mit `ifAvailable`; ist ein anderer Tab
offen, unterbleibt das Löschen und dieser Tab räumt später auf.

**Kein IndexedDB.** Im privaten Modus oder bei gesperrten Website-Daten schlägt das Öffnen fehl.
Dann arbeitet der Editor wie heute ohne Puffer, und der Browser warnt beim Schließen, solange
Änderungen nicht übertragen sind (`beforeunload`).

### 6.4 Speicheranzeige

Die Anzeige wird wahr statt zeitgesteuert:

| Zustand                         | Anzeige                                              |
| ------------------------------- | ---------------------------------------------------- |
| verbunden, nichts Unbestätigtes | „Gespeichert"                                        |
| verbunden, Unbestätigtes        | „Speichert …"                                        |
| getrennt, Puffer aktiv          | „Offline – Änderungen liegen auf diesem Gerät"       |
| getrennt, kein Puffer           | „Offline – Änderungen gehen beim Schließen verloren" |

„Gespeichert" heißt: in der Datenbank. Der Server meldet jeden erfolgreichen Store als
Yjs-Zustandsvektor (`orimora:stored`); der Editor vergleicht ihn mit dem, was er hält
(`PersistenceTracker`, `collab-persistence.ts`). „Empfangen" genügt nicht, weil ein Store
scheitern und neu geplant werden kann (Review 2, Befund 3).

### 6.5 Datenschutz

Der Puffer legt Dokumentinhalt unverschlüsselt im Browserprofil ab. Das ist eine neue Speicherung
personenbezogener und vertraulicher Daten auf dem Endgerät und braucht eine Begründung und
Grenzen.

| Risiko                                                           | Umgang                                                                                                                                                                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inhalt bleibt nach der Sitzung auf geteilten Geräten liegen      | Datenminimierung: Der Puffer lebt nur, solange etwas nicht übertragen ist (6.2, Punkt 4). Kein dauerhafter lokaler Bestand.                                                                        |
| Abmelden lässt Daten zurück                                      | Abmelden löscht alle Puffer des Nutzers. Gibt es nicht Übertragenes, fragt der Dialog vorher nach.                                                                                                 |
| Ein anderer Nutzer desselben Browserprofils sieht fremden Inhalt | Der Datenbankname enthält die Nutzer-ID; der Client öffnet nur die eigenen. Kein Schutz gegen jemanden mit Zugriff auf das Profil.                                                                 |
| Entzogenes Leserecht, gelöschtes Dokument, gelöschtes Konto      | Lehnt der Server die Verbindung ab (`denied`), wird der Puffer dieses Dokuments gelöscht. Verwaiste Puffer verfallen nach 30 Tagen.                                                                |
| Rechtsgrundlage und Transparenz                                  | Technisch notwendige Speicherung auf Wunsch des Nutzers (Schutz vor Datenverlust), keine Einwilligung nötig. Eintrag in der Datenschutzerklärung und in der Doku, mit Hinweis auf geteilte Geräte. |

Die Datenschutzerklärung der gehosteten Instanz ist anzupassen (Aufgabe für Sebastian, Textvorschlag
liefere ich mit).

## 7. Was sich für Nutzer ändert

- Erwähnungen, Backlinks, Revisionen, Punkte und Webhooks folgen jeder echten Änderung, auch wenn
  sie nur über die Live-Verbindung kam. Sie kommen 2 bis 10 Sekunden nach dem Tippen statt nach 1.
- Revisionsnummern steigen nur noch bei echter Änderung.
- Punkte und „zuletzt bearbeitet von" gehen an die Person, die getippt hat.
- Die Speicheranzeige zeigt den tatsächlichen Stand.
- Tippt jemand ohne Verbindung und schließt den Tab, ist der Text beim nächsten Öffnen auf
  demselben Gerät wieder da.
- Ein Deploy trennt offene Editoren kurz; sie verbinden sich neu, ohne Verlust.

## 8. Migration und Rückweg

- Eine handgeschriebene Migration: `ALTER TABLE "yjs_documents" ADD COLUMN "generation" uuid NOT
NULL DEFAULT gen_random_uuid()`. Der Default wird je Zeile ausgewertet, jede bestehende Zeile
  bekommt eine eigene Generation. Additiv, kein `DOWN` nötig.
- Keine Datenmigration über Inhalte. Vor dem Deploy das Divergenz-Skript laufen lassen (zuletzt 0
  Abweichungen); weicht ein Dokument ab, gewinnt beim ersten Commit der Yjs-Zustand.
- Rückweg: Commits einzeln zurücknehmbar, in umgekehrter Reihenfolge. Nach einem Rückweg von Teil
  A sendet der Editor wieder Text über HTTP; lokale Puffer bleiben liegen und verfallen.

## 9. Reihenfolge der Umsetzung

Jeder Schritt ist ein eigener Commit mit Tests, einzeln lauffähig.

1. `body-equality.ts` (`bodiesEqual`, `stableStringify` umgezogen) mit Tests.
2. `body-commit.ts` (`snapshotYDoc`, `commitBody`) mit Tests gegen zwei festgeschriebene
   Verbindungen (Z8): gleichzeitige Commits, sich gegenseitig verlinkende Dokumente, Papierkorb,
   Größengrenze, Notausgang.
3. Store-Hook auf `storeCollabDocument`; Test-Server ruft den Produktionscode.
4. Port unter Mutex auf `commitBody`.
5. `publishBodyChanged` samt Autoren-Erfassung und Stateless-Nachricht; Route verliert die
   Nebenwirkungen des Textes.
6. Client: Text aus dem HTTP-Save entfernen, Schema und Route anpassen, Alt-Schreibpfad sperren.
   **Erst nach Schritt 5**, sonst gäbe es ein Fenster ohne Nebenwirkungen.
7. Herunterfahren (Teil B) mit Test gegen echte Sockets und einem Lauf des echten `server.js`.
8. Migration `generation`, lokaler Puffer (Teil C), Speicheranzeige, Abmelden, Texte EN und DE.
9. Doku (`collaboration/CLAUDE.md`, Betriebshandbuch, Datenschutzhinweis), PR #64 und Issue #52
   schließen.

E2E, jeweils auch bei 375 px: Tippen ohne HTTP-Save erzeugt Revision und Backlink; Erwähnung
benachrichtigt; zweiter passiver Tab bekommt keine Punkte; getrennt tippen, Tab schließen, neu
öffnen, Text ist da und kommt beim Server an; Neustart des Servers mit offenem Editor ohne
Verlust.

## 10. Entscheidungen zur Freigabe

| Nr. | Frage                                                                                                            | Empfehlung                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| E1  | Den HTTP-Save für den Text ganz streichen und die Nebenwirkungen zum Schreiber ziehen (statt Version 2)?         | Ja. Weniger Code, keine neuen Spalten, schließt R5 und R8, entspricht dem im Juni freigegebenen Zielbild.  |
| E2  | Autoren je Speicherfenster erfassen, Punkte an alle, „zuletzt bearbeitet" an den letzten?                        | Ja. Alternative: nur der letzte Schreiber; einfacher, aber wer zuerst tippt, geht leer aus.                |
| E3  | Lösen Änderungen über MCP und REST dieselben Benachrichtigungen aus wie der Editor (Leser, Erwähnungen, Punkte)? | Leser und Erwähnungen ja, Punkte nein. Heute lösen sie nichts davon aus.                                   |
| E4  | Puffer als reiner Schutz für nicht Übertragenes (wird danach gelöscht) statt dauerhafter lokaler Kopie?          | Ja. Dauerhafte Kopien brächten schnelleres Öffnen, aber Dokumentinhalt läge unbegrenzt auf jedem Gerät.    |
| E5  | Lokaler Stand passt nicht mehr zur Generation des Dokuments: verwerfen oder dem Nutzer als Download anbieten?    | Hinweis mit „Als Datei sichern" und „Verwerfen". Der Fall ist selten, stilles Verwerfen wäre Datenverlust. |
| E6  | `closeIdleConnections`/`closeAllConnections` in `server.js` in diesem Zug?                                       | Ja. Ohne sie endet das Herunterfahren trotz gespeicherter Dokumente im harten Abbruch.                     |

## 11. Nicht geprüft

1. Kein Teil ist gebaut oder gelaufen.
2. Dass `wss.clients` alle Collab-Sockets enthält und ihr Schließen den Abgleich der Clients mit
   der neuen Instanz sauber auslöst, ist aus dem Code gelesen, nicht nachgestellt. Schritt 7 prüft
   es gegen echte Sockets.
3. `flushPendingStores`, `getDocumentsCount`, `saveMutex` und `debouncer` sind öffentliche Felder
   von Hocuspocus 4.9.0, aber keine zugesicherte Schnittstelle. Die Version ist als `^4`
   eingetragen; ein Vertragstest hält das Verhalten fest.
4. Ob die Stateless-Nachricht mit der Generation zuverlässig nach dem ersten Sync und vor dem
   Öffnen des Puffers ankommt, hängt an der Reihenfolge im Client (der Puffer wartet auf beides).
   Nicht nachgestellt.
5. Web Locks sind in allen aktuellen Browsern vorhanden (Safari ab 15.4). Verhalten in
   eingebetteten WebViews nicht geprüft; fehlt die Schnittstelle, läuft der Editor ohne Puffer.
6. Rechenzeit von Schnappschuss und Vergleich bei sehr großen Dokumenten: nicht gemessen. Heute
   leitet der Store die Projektion ebenfalls bei jedem Lauf ab.
7. Die Zuschreibung über `onChange` setzt voraus, dass jedes Update den Kontext seiner Verbindung
   trägt. Für 4.9.0 gelesen (`Hocuspocus.handleDocumentUpdate`, Feld `context`), nicht gemessen.
8. Mehrere App-Instanzen bleiben außen vor (Mutex und geladene Dokumente sind prozesslokal). Bei
   horizontaler Skalierung neu bewerten, wie im Juni als Stufe 4 festgehalten.

## 12. Unabhängige Prüfungen während der Umsetzung

Der Entwurf wurde mit Claude Fable 5.2 geschrieben, die Umsetzung läuft mit Claude Opus 5.5. Die
Schritte unten sind die, bei denen ein Fehler stillen Datenverlust bedeutet und Tests grün bleiben
können, obwohl etwas falsch ist. Für jeden ist nach dem Bau eine Prüfung durch eine zweite,
nicht am Bau beteiligte Instanz fällig (Fable, sobald verfügbar, sonst `/code-review` auf Stufe
`high` mit diesem Abschnitt als Auftrag). Ein Schritt gilt erst als fertig, wenn seine Prüfung
ohne Befund der Stufe hoch zurückkommt.

| Nr. | Nach Schritt | Was zu prüfen ist                                                                                                                                                                                                                     | Test, der es festhalten muss                                                                                                                                                 |
| --- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | 2            | Sperrreihenfolge: erst Mutex, dann Transaktion; in der Transaktion `FOR NO KEY UPDATE` auf `documents` vor jedem Zugriff auf `yjs_documents`; `lock_timeout` gesetzt. Kein Pfad, der umgekehrt sperrt (Alt-Schreibpfad, Laden, Port). | Zwei festgeschriebene Verbindungen: gleichzeitiger Commit auf dasselbe Dokument; zwei Dokumente, die sich gegenseitig verlinken, gleichzeitig.                               |
| P2  | 2            | Schnappschuss synchron: Zustand und Projektion im selben Tick, kein `await` dazwischen. Notausgang schreibt den Zustand allein, nie die Projektion allein.                                                                            | Dokument, dessen Projektion sich nicht schreiben lässt (NUL-Zeichen im Text): Zustand gespeichert, Projektion unverändert, `fatal` gemeldet.                                 |
| P3  | 2            | `bodiesEqual`: Formunterschied zwischen Editor-JSON und Yjs-Projektion zählt nicht als Änderung; `null` gleich leerem Dokument.                                                                                                       | Tabelle mit Paaren, die gleich bzw. ungleich sein müssen, darunter Altbestand in Editor-Form.                                                                                |
| P4  | 4            | Port: Delta und Schnappschuss unter der Mutex gebildet; der Store nach `disconnect()` findet `changed = false` und löst keine zweiten Nebenwirkungen aus.                                                                             | Port-Schreiben, danach Store: genau eine Revision, ein Webhook.                                                                                                              |
| P5  | 5            | Nebenwirkungen nur bei `changed`; Autoren aus `onChange` korrekt, passiver Tab bekommt nichts; Updates ohne Nutzerkontext zählen nicht. Mention-Differenz gegen den alten Spalteninhalt.                                              | Zwei Verbindungen, nur eine tippt: Punkte und `lastModifiedById` nur für sie. Erwähnung hinzufügen löst genau einen Ping aus, erneutes Speichern keinen.                     |
| P6  | 6            | Kein Fenster ohne Nebenwirkungen: Schritt 6 erst, wenn 5 live ist. Route lehnt `content`/`text` ab; Alt-Schreibpfad prüft „keine Zeile in `yjs_documents`" in der Transaktion.                                                        | E2E: Tippen ohne HTTP-Save erzeugt Revision und Backlink.                                                                                                                    |
| P7  | 7            | Herunterfahren: Sockets werden wirklich geschlossen (nicht nur `closeConnections`); gewartet wird, bis kein Dokument mehr geladen ist; Zeitgrenze greift; danach endet `httpServer.close` auch mit offener SSE-Verbindung.            | Gegen echte Sockets und das echte `server.js`: Änderung tippen, SIGTERM innerhalb der Speicherfrist, Neustart, Änderung ist in der Datenbank.                                |
| P8  | 8            | Puffer: wird erst nach dem ersten Server-Sync geöffnet und gemischt; Generation passt, sonst kein Mischen; Löschen nur unter exklusiver Web-Lock; Abmelden und `denied` löschen; nichts Unübertragenes geht beim Aufräumen verloren.  | E2E: getrennt tippen, Tab schließen, neu öffnen, Text da und beim Server. Zwei Tabs, einer räumt auf: Puffer des anderen bleibt. Generation geändert: Hinweis statt Mischen. |
| P9  | 8            | Datenschutz: Datenbankname enthält Nutzer-ID; kein Inhalt in Logs; verwaiste Puffer verfallen nach 30 Tagen; Text der Datenschutzerklärung liegt bei.                                                                                 | Unit-Test für Namensbildung und Verfall.                                                                                                                                     |
| P10 | 9            | Gesamtschau gegen die Invarianten I1 bis I3 aus Abschnitt 3, einschließlich Divergenz-Skript vor und nach dem Deploy (Erwartung: 0 Abweichungen).                                                                                     | Divergenz-Bericht auf Produktion vor und nach dem Deploy.                                                                                                                    |

Alle E2E-Prüfungen zusätzlich bei 375 px Breite.

### 12.1 Befunde während der Umsetzung

- **Schritt 4, Mutex vor der Mutation (`21d097b`).** Abweichend von §4.4 nimmt der Port die
  Mutex schon vor `conn.transact`, nicht erst danach. Sonst verbucht ein Store, der zwischen
  Mutation und Commit fällig wird, die Port-Änderung als Editor-Änderung (falscher Autor,
  Historien-Ursprung `editor`). Gefunden, weil der Test-Server seit Schritt 3 den echten
  Store-Hook nutzt. Für P4 mitprüfen.
- **Schritt 2, vorübergehende Fehler (`f3fd61e`).** Deadlock, Serialisierungsfehler und
  Sperr-Zeitüberschreitung werden weitergeworfen statt in den Notausgang zu laufen. Für P1
  mitprüfen.
- **Schritt 2, Log ohne Inhalt.** Der Notausgang loggt nur den SQLSTATE; der Fehler selbst
  trägt die Query-Parameter und damit den Dokumenttext. Für P9 mitprüfen.
- **Schritt 5, Nebenwirkungen des Ports (E3).** MCP, REST v1 und der interne Body-Command lösen
  Webhook und Leser-Benachrichtigung schon selbst aus; `publishBodyChanged` ergänzt für den Port
  nur die Erwähnungs-Pings, sonst kämen sie doppelt.
- **Schritt 6, Alt-Schreibpfad.** `saveDocumentContent` liegt jetzt in
  `services/legacy-body-write.ts`, sperrt die Zeile und prüft „kein Yjs-Zustand" in der
  Transaktion (wie in §4.5 verlangt).
- **Schritt 8a, Zeile für leere Dokumente.** Die Zeile in `yjs_documents` entsteht beim
  Verbinden (`collab-generation.ts`), nicht erst beim ersten Store, damit der Editor die
  Generation vor dem ersten Tastendruck kennt. Folge: Der Alt-Schreibpfad des stdio-MCP weist
  auch ein einmal im Editor geöffnetes leeres Dokument ab.
- **Schritt 8b, Puffer ohne `y-indexeddb` (E4).** `y-indexeddb` schreibt beim Öffnen den
  ganzen Dokumentzustand; der Puffer speichert stattdessen nur die lokal getippten Updates.
  Statt einer geteilten Datenbank je Dokument hat jeder Tab einen eigenen Puffer unter einer
  exklusiven Web-Lock; verwaiste Puffer (Lock frei) übernimmt der nächste Tab. Damit entfällt
  die Regel „Löschen nur unter exklusiver Lock" aus §6.3, ein Tab löscht nie fremde Puffer.
  Der Index der Puffer liegt in `localStorage`. Die Abhängigkeit `y-indexeddb` ist entfernt.
- **Schritt 8b, Abmelden.** Ein zentraler `submit`-Listener (`hooks.client.ts`) löscht beim
  Abmelden alle unbelegten Puffer des Browsers (nicht nur die des Nutzers, siehe Kommentar in
  `local-buffer.ts`) und fragt per Browser-Dialog nach, wenn einer noch Ungesendetes hält. Der
  Puffer eines noch offenen Tabs bleibt dabei unberührt.
- **Schritt 8b, mehrere Konflikte.** Hat ein Dokument mehrere unpassende Puffer, zeigt der
  Editor einen Hinweis zur Zeit; die übrigen erscheinen beim nächsten Öffnen.
- **Review 2026-11-26 (`/code-review high`, 10 Befunde, alle behoben):** Store plant nach
  vorübergehenden Fehlern selbst neu (Hocuspocus 4.9 tut es nicht, Dokument wäre sonst beim
  Entladen verloren); Port committet ausstehende Editor-Änderungen vorab und macht eine
  gescheiterte Mutation per `Y.UndoManager` rückgängig; Laden legt die Yjs-Zeile unter der
  Zeilensperre auch für leere Dokumente an (der vorgeschlagene Fix „Zeile aus dem Inhalt beim
  Verbinden" hätte das leer geladene Dokument im Speicher nicht korrigiert); Abmelden verwirft
  auch den Puffer des eigenen Tabs; ein beim Abbau noch startender Puffer wird aufgelöst; hängende
  Sockets werden beim Herunterfahren getrennt; Autoren bei `state_only` und der Historien-Autor
  korrigiert; Tests für Puffer, Nebenwirkungen und Abmelden. Commits `e6cce92` bis `1839320`.
- **Review 2, 2026-11-26 (`/code-review high --max-findings all`, 9 Befunde; 8 behoben,
  Befund 5 per Probe widerlegt).** Der Server bestätigt jeden Store als Zustandsvektor; Puffer,
  Speicheranzeige und Abmelde-Rückfrage richten sich danach statt nach „empfangen + 15 s"
  (3, 7). Die Reichweite eines Updates kommt aus seinen Structs, weil
  `Y.encodeStateVectorFromUpdate` für jedes Update außer dem ersten eines Clients leer ist. Die
  Anzeige blieb auf „Gespeichert" stehen, weil der Effekt sich selbst neu startete (1). Ein
  Port-Befehl auf ein inzwischen gelöschtes Dokument wird rückgängig gemacht (4). Neustart der
  Datenbank und abgerissene Verbindungen zählen als vorübergehend, auch beim Team-Lookup (2);
  der ursprüngliche Projektionsfehler wird gemeldet, bevor der Notausgang läuft (6); ohne
  Hocuspocus-Instanz überlässt der Store den Neuversuch dem Aufrufer (9). Abmelden prüft jeden
  Versuch und sendet eine verborgene Kopie des Formulars samt Button-Feldern per `submit()` (8);
  das Original erneut abzuschicken scheiterte im echten Menü (Chromium sendete den zweiten
  Submit des noch eingehängten Formulars nicht). Commits `7122254`, `158fccc`, `b35e6cf`.
- **Review 3, 2026-11-26 (`/code-review high --max-findings all` und eine unabhängige Prüfung
  gegen P1–P10; 19 Befunde nach Abgleich, 17 behoben, M und O bewusst nicht).**
    - **A:** Store-Bestätigungen sind jetzt Yjs-Snapshots (Zustandsvektor und Delete-Set),
      geprüft mit `Y.snapshotContainsUpdate`. Mit dem Zustandsvektor allein galt eine reine
      Löschung sofort als gespeichert.
    - **B:** Der Puffer hält eine Änderung ab dem Update, nicht erst, wenn seine Datenbank offen
      ist.
    - **C:** Der Port committet ausstehende Editor-Änderungen in einer Schleife und nimmt
      Mutation, Schnappschuss und Historien-Delta in einem Tick (`port-commit.ts`).
    - **D:** DB-Fehler verlassen den Body-Schreibpfad nur redigiert (`db-error.ts`). Drizzle
      schrieb den Dokumenttext in die Fehlermeldung, und von dort gelangte er in den
      Error-Tracker.
    - **E:** Ein `localStorage`-Key pro Puffer statt einer gemeinsamen Liste.
    - **F:** Abgelaufene Puffer werden beim App-Start gelöscht. Die Doku sagte „spätestens nach
      30 Tagen“ und sagt jetzt, wann das tatsächlich passiert.
    - **G:** `bodiesEqual` füllt die Schema-Standardwerte auf.
    - **H:** Der Zugriffsentzug nach dem Sync löscht die Puffer und sperrt den Editor.
    - **I:** Ein Puffer, dessen Basis fehlt, wird behalten und angeboten.
    - **J:** `state_only` im Port ist ein Infrastrukturfehler.
    - **K:** Der Retry-Zähler wird zurückgesetzt.
    - **L:** Der Pufferstatus wird beim Dokumentwechsel zurückgesetzt.
    - **N:** IndexedDB-Schreibvorgänge warten auf den Commit.
    - **R/P:** Konventionen.
    - **S:** `lock_timeout` auch beim Laden.
    - **Nicht geändert:** M (die Abmelde-Rückfrage darf einmal zu oft fragen) und O. Die
      Migration `0106` schreibt wegen des volatilen Defaults `gen_random_uuid()` die Tabelle
      `yjs_documents` neu, unter ACCESS EXCLUSIVE. Bei der heutigen Größe sind das Sekunden.
      Die Datei bleibt unverändert, weil der Migrations-Runner per Inhalts-Hash zählt.
    - **Beim E2E-Test zu P8 gefunden:** Ein Update pro IndexedDB-Transaktion fiel bei schnellem
      Tippen zurück. Ein sofort geschlossener Tab verlor die Warteschlange. Jetzt wird gebündelt
      geschrieben, und der Puffer fragt vor dem Schließen, solange etwas ungeschrieben ist.
    - **Bekannte Grenze für P10:** `scripts/collab-divergence-report.mjs` normalisiert ohne
      Schema. Fehlende Standard-Attribute im Altbestand zeigt es als Abweichung, `bodiesEqual`
      nicht mehr.
    - **Wo die Prüfungen jetzt festgehalten sind:**
        - P1: `body-commit.race.test.ts`
        - P2: `body-commit.test.ts`, inklusive dessen, was beim Error-Tracker ankommt
        - P3: `body-equality.test.ts`, mit Paaren über Yjs
        - P4: `document-body-service.integration.test.ts`, inklusive Tippen während des Befehls
        - P5: `collab-attribution.integration.test.ts`, über echte WebSockets
        - P6 und P8: `e2e/collab-body.spec.ts` (375 px: Ausfall, zwei Tabs) und
          `local-buffer.test.ts` (Generation, Verfall, fehlende Basis)
        - P7: `yarn check:collab-shutdown` gegen den gebauten `server.js`, Teil des
          Release-Smoke-Tests
        - P9: `registry.test.ts`, `local-buffer.test.ts`
        - P10 bleibt der Divergenz-Bericht auf Produktion.
- **Schritt 8b, Test-Werkzeug.** Playwrights `setOffline` trennt eine bestehende WebSocket-
  Verbindung nicht. Ausfälle wurden deshalb durch Anhalten des Servers nachgestellt.
