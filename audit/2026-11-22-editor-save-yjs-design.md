# Editor-Speichern und Yjs: ein Schreiber für den Dokumenttext

Stand: 2026-11-22. Status: **Entwurf, Kritik liegt vor (siehe unten), wartet auf Freigabe.** Bezug: Issue #52.

## Problem

Der Text eines Dokuments hat zwei Speicherorte:

- `yjs_documents.state`: der Yjs-Zustand. Sobald er existiert, ist er maßgeblich; Editor und
  Body-Command Port (MCP, REST v1, Checkpoints) laden und schreiben ihn.
- `documents.content` und `documents.text`: die Projektion. Export, Suche, MCP-Lesen und der
  Plugin-Pull lesen sie.

Die Projektion hat heute zwei Schreiber:

1. den Mirror im Collab-Store-Hook (schreibt, was im Yjs-Zustand steht, 2 bis 10 Sekunden nach
   einer Änderung),
2. den HTTP-Save des Editors (`POST /api/documents.update`, entprellt 1 Sekunde, dazu Strg+S,
   `sendBeacon` beim Verlassen). Er schreibt den Text, den **dieser Browser-Tab** gerade sieht.

Schreiber 2 prüft nicht, ob sein Text zum Yjs-Zustand passt. Er feuert immer, auch parallel zur
Collab-Verbindung, auch wenn die Verbindung getrennt ist.

## Was dadurch passiert

| Nr. | Szenario                                                                                | Folge                                                                                              |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| S1  | WebSocket fällt aus, HTTP geht weiter, Tab wird vor dem Reconnect geschlossen           | Projektion zeigt Text, den Yjs nie bekam. Beim nächsten Öffnen gewinnt Yjs, der Text verschwindet. |
| S2  | Collab-Aufbau scheitert (`onError`), der Editor wechselt still auf „lokales Bearbeiten“ | Die ganze Sitzung landet nur in der Projektion und geht beim nächsten Öffnen verloren.             |
| S3  | Ein veralteter Tab sendet spät (fehlgeschlagener Save, später `sendBeacon`)             | Leser sehen alten Text, bis der nächste Store ihn überschreibt.                                    |
| S4  | Zwei Tabs oder vertauscht ankommende Requests                                           | Projektion springt kurz zurück, heilt nach spätestens 10 Sekunden.                                 |
| S5  | Unterschiedliche JSON-Form von Editor und Yjs-Projektion                                | Projektion wechselt zwischen zwei Formen; die Prüfung „hat sich etwas geändert“ schlägt falsch an. |

In S1 und S2 verhindert der HTTP-Save keinen Verlust. Er verdeckt ihn: Export und MCP zeigen den
Text noch, der Editor zeigt ihn nach dem Neuladen nicht mehr. Genau so sind die zwei Dokumente
entstanden, die am 2026-11-22 repariert wurden.

Der HTTP-Save trägt außerdem Nebenwirkungen, die der Mirror nicht hat: `revision`,
`lastModifiedById`, Backlink-Index, Punkte, Webhook `document.updated.debounced`,
Reader-Benachrichtigung, Mention-Pings.

## Ziel

Für ein kollaboratives Dokument gibt es **genau eine Quelle für den Text**: den Yjs-Zustand. Die
Projektion ist nie neuer und nie anders als das, was der Yjs-Zustand hergibt. Die Nebenwirkungen
des Speicherns bleiben erhalten.

## Optionen

| Option | Idee                                                                    | Bewertung                                                                                                                                                                      |
| ------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a      | Client sendet keinen Text mehr, Nebenwirkungen ziehen in den Store-Hook | Sauberer Endzustand, aber großer Umbau: Im Store-Hook fehlen Request-Kontext und verlässliche Zuordnung zum Nutzer. Schützt nicht vor alten, noch offenen Tabs.                |
| b      | Server schreibt den HTTP-Text über Yjs (replace)                        | **Verwerfen.** Ein bis zu einer Sekunde alter Snapshot würde die jüngsten Zeichen eines zweiten Tippenden als echte Löschung in den CRDT schreiben. Aus S3 würde Datenverlust. |
| c      | Server verwirft den HTTP-Text, sobald das Dokument kollaborativ ist     | Kleine, reine Server-Änderung, keine Migration, wirkt sofort auch gegen alte Tabs. Die Nebenwirkungen laufen weiter, gerechnet auf dem Yjs-Inhalt.                             |
| d      | Versionsprüfung am HTTP-Save (optimistic lock)                          | Heilt S3 und S4, nicht S1 und S2. Die Doppelschreibung bleibt.                                                                                                                 |

## Vorschlag: Option c, gehärtet

**Regel 1, Server.** Kommt ein HTTP-Save mit Text für ein Dokument, das kollaborativ ist, wird
der mitgeschickte Text verworfen. „Kollaborativ“ heißt: Es gibt eine Zeile in `yjs_documents`
**oder** das Dokument ist gerade im Collab-Server geladen.

- Ist das Dokument geladen, schreibt der Server die Projektion aus dem geladenen Yjs-Dokument,
  mit derselben Funktion wie der Mirror, in einer Transaktion mit den Metadaten.
- Ist es nicht geladen, bleibt die Projektion unberührt; der letzte Store hat sie bereits
  geschrieben.
- `revision`, `lastModifiedById`, Backlinks und der Mention-Vergleich werden auf diesem
  maßgeblichen Inhalt gerechnet, nicht auf dem Text aus dem Request.
- Ohne Yjs-Zustand und ohne geladenes Dokument (Importe, Vorlagen, API ohne Editor) bleibt das
  Verhalten wie heute.

**Regel 2, Client.** Scheitert der Aufbau der Zusammenarbeit, wird der Editor schreibgeschützt
und zeigt einen Hinweis, statt still lokal weiterzuschreiben (S2). Vorlagen-Editor und
Share-Ansicht arbeiten ohne Zusammenarbeit und sind nicht betroffen.

**Regel 3, Betrieb.** `scripts/collab-divergence-report.mjs` läuft vor und nach dem Deploy.
Bestehende Abweichungen heilt die Änderung nicht rückwirkend.

Client-Protokoll und Request-Schema bleiben unverändert. Rückweg: Commit zurücknehmen.

## Was sich für Nutzer ändert

- Text, der bei getrennter Verbindung getippt wird, steht nicht mehr vorübergehend in Export und
  Suche. Er liegt im Browser und kommt beim Reconnect an. Wird der Tab vorher geschlossen, ist er
  verloren, wie heute, aber ohne den irreführenden Zwischenstand.
- Scheitert die Zusammenarbeit beim Öffnen, ist das Dokument bis zum Neuladen schreibgeschützt.

## Risiken und offene Punkte

| Nr. | Risiko                                                                                                     | Umgang                                                                                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Der Save kommt 1 Sekunde nach dem Tippen, der Store erst nach 2 bis 10. Backlinks aus der Spalte wären alt | Deshalb die Projektion beim Save aus dem geladenen Yjs-Dokument schreiben (Regel 1), nicht nur den Text verwerfen.                                         |
| R2  | Neues leeres Dokument: Die Yjs-Zeile entsteht erst beim ersten Store                                       | Deshalb zählt „geladen“ als kollaborativ. Ohne diese Bedingung würde in den ersten Sekunden weiter der Client-Text geschrieben.                            |
| R3  | Geladenes Yjs-Dokument ist nach einem Ladefehler leer                                                      | Der Save würde eine leere Projektion schreiben. Zu klären: Wie erkennt der Server diesen Zustand, und verweigert er dann das Schreiben?                    |
| R4  | Wettlauf: Die Prüfung „kollaborativ?“ und das Schreiben liegen nicht in derselben Transaktion              | Prüfung in die Transaktion ziehen oder die Bedingung „geladen“ (prozesslokal, synchron) zuerst prüfen.                                                     |
| R5  | Fehlzuordnung: Der Save eines passiven oder getrennten Tabs schreibt fremde Änderungen dem Sender zu       | Besteht heute schon (jeder Tab eines Schreibberechtigten sendet). Nicht Teil dieses Fixes; Folge-Issue: nur lokale Änderungen lösen einen Save aus.        |
| R6  | Mehrere App-Instanzen: „geladen“ meint nur diesen Prozess                                                  | Orimora läuft als ein Prozess mit eingebettetem Collab-Server. Der Body-Command Port setzt dasselbe voraus. Bei horizontaler Skalierung neu bewerten.      |
| R7  | Yjs-Zustand über dem Größenlimit: Der Store bricht ab, der Mirror läuft nie                                | Nicht Teil dieses Fixes. Der Save würde die Projektion aus dem geladenen Dokument schreiben, der Zustand selbst ginge beim Entladen verloren. Folge-Issue. |

## Tests

- Integration: veralteter Client-Text ändert Projektion und Yjs-Zustand nicht; geladenes
  Yjs-Dokument ist der Projektion voraus → Projektion, Backlinks und Mentions folgen dem
  Yjs-Inhalt; nicht geladenes Dokument → nur Metadaten; ohne Yjs-Zustand Verhalten wie bisher;
  Rechteprüfung unverändert; neues leeres Dokument, geladen, noch ohne Zeile (R2).
- E2E: tippen, veralteten Text per HTTP senden, Export und Neuladen zeigen den getippten Text.
- Client: Scheitern des Collab-Aufbaus macht den Editor schreibgeschützt.

## Nicht Teil

- Client sendet nur noch ein Signal statt des vollen Texts (Option a als Endzustand).
- Lokale Zwischenspeicherung im Browser bei getrennter Verbindung (S1).
- Zuordnung der Nebenwirkungen zum tatsächlichen Autor (R5).

## Entscheidungen zur Freigabe

1. Option c wie beschrieben?
2. R3: Soll der Server das Schreiben einer leeren Projektion verweigern, wenn die Spalte vorher
   Text hatte und das Dokument gerade erst geladen wurde?
3. Schreibschutz bei gescheitertem Collab-Aufbau (Regel 2) jetzt mit umsetzen?

## Kritik (2026-11-22, unabhängiger Gutachter, gegen den Code geprüft)

Urteil: **mit Auflagen freigeben.** Die Richtung stimmt, in der Form oben erreicht der Vorschlag
sein Ziel nicht. K1 und K2 habe ich selbst am Code nachgeprüft.

| Nr. | Schwere  | Befund                                                                                                                                                                                                                              | Auflage                                                                                                                                  |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | kritisch | Scheitert die Umwandlung beim ersten Laden, gibt `loadCollabInitialState` `null` zurück; das Dokument lädt leer, und der erste Tastendruck überschreibt über den Mirror den echten Text. Das besteht heute und liegt nicht am Save. | A1: Ladefehler wirft, das Dokument wird nicht geladen. `null` nur bei wirklich leerer Spalte.                                            |
| K2  | kritisch | Regel 2 trifft den falschen Fall. Lässt ein Proxy keine WebSockets durch, bleibt der Editor heute editierbar, speichert nichts und zeigt nur „Verbindung wird hergestellt“. Alles Getippte ist beim Neuladen weg.                   | A2: Editor bis zum ersten Sync schreibgeschützt, nach Zeitablauf ein klarer Hinweis. Doku: WebSocket ist Voraussetzung.                  |
| H1  | hoch     | Schreibt der Save nur die Projektion aus dem geladenen Dokument, ist die Spalte dem gespeicherten Yjs-Zustand bis zu 10 Sekunden voraus. Ein Absturz oder Deploy in diesem Fenster erzeugt wieder eine Abweichung.                  | A3: Yjs-Zustand und Projektion gemeinsam schreiben oder die Projektion im Save nicht schreiben. Beim Herunterfahren Stores leeren.       |
| H2  | hoch     | Nebenwirkungen feuern ohne Änderung (ein getrennter Tab erhöht `revision`, vergibt Punkte, löst Webhooks aus) oder gar nicht (Mention-Ping entfällt, wenn der Mirror vor dem Save schrieb).                                         | A5: Nebenwirkungen an eine echte Inhaltsänderung binden; Mention-Lücke eigens lösen.                                                     |
| M1  | mittel   | Save und Store schreiben ohne gemeinsame Sperre; ein älterer Save kann nach dem Store landen.                                                                                                                                       | Mit A3 gelöst (Schreiben unter der Sperre des Stores).                                                                                   |
| M2  | mittel   | „Geladen“ ist als Kriterium brüchig (Ladephase, prozesslokal).                                                                                                                                                                      | A4: Die Yjs-Zeile auch für leere Dokumente beim ersten Laden anlegen; die Prüfung wird eine reine Datenbankbedingung in der Transaktion. |

Nicht genannt und für S1 überlegen (Phase 2): Der HTTP-Save überträgt ein Yjs-Update statt JSON,
der Server führt es zusammen. Text käme auch bei totem WebSocket und per `sendBeacon` an.

## Abgleich mit der bereits gebauten Lösung (PR #64)

| Punkt                                      | PR #64                                                                 | Urteil                    |
| ------------------------------------------ | ---------------------------------------------------------------------- | ------------------------- |
| Client-Text verwerfen                      | Ja, wenn eine Yjs-Zeile existiert                                      | richtig                   |
| Neues leeres Dokument (M2)                 | Nicht abgedeckt: bis zum ersten Store wird der Client-Text geschrieben | Lücke                     |
| Projektion aus dem geladenen Dokument (H1) | Schreibt nur die Spalte, nicht den Yjs-Zustand                         | Lücke                     |
| Prüfung in der Transaktion (M1, R4)        | Prüfung vor der Transaktion, keine Sperre                              | Lücke                     |
| Nebenwirkungen (H2)                        | Feuern weiter bei jedem Save                                           | Lücke                     |
| Ladefehler (K1)                            | Nicht behandelt                                                        | Lücke, besteht unabhängig |
| WebSocket nicht erreichbar (K2)            | Nur der seltene `onError`-Fall macht schreibgeschützt                  | Lücke                     |
| Tests                                      | 7 Integrationstests, 1 E2E-Test, in CI grün                            | brauchbar als Grundlage   |

PR #64 ist ein richtiger Teilschritt, deckt aber die beiden kritischen Befunde nicht ab und
erfüllt A3 bis A5 nicht. Er wird nicht in dieser Form gemergt.
