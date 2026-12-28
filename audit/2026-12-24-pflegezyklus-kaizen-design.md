# Pflegezustand je Dokument, Pflegezyklus und Kaizen-Score: Design

Stand: 2026-12-24. Status: **Entwurf, wartet auf Freigabe der Entscheidungen E1 bis E9.** Kein Code
davor. Anlass ist das Anforderungspapier „Nachweisfähige Metadaten in Orimora" vom 2026-12-24, das
ohne Kenntnis des Codes entstand. Dieses Dokument übernimmt dessen Kern und schneidet ihn auf den
heutigen Stand zu.

## Befund

Der Kaizen-Score (`src/lib/server/gamification/kaizen.ts`) misst Aktivität und nicht, ob Wissen
stimmt:

- 40 von 100 Punkten gibt es für den Anteil eigener Dokumente, die in den letzten 30 Tagen
  geändert wurden. Ein Dokument, das seit einem Jahr richtig ist, gilt nach 90 Tagen als veraltet.
- „Verfeinert" und „frisch" messen fast dasselbe; sie unterscheiden sich nur durch
  `revision > 1`.
- „Wieder angesehen" zählt alle im Team angesehenen Dokumente der Person, teilt aber durch die
  Zahl der selbst erstellten. Das ist ein Fehler.
- Den Score gibt es nur je Person auf der Startseite, nicht je Dokument.
- Zwei Punkteaktionen setzen schon heute falsche Anreize: `knowledge_maintained` belohnt jede
  Änderung an einem Dokument, das älter als 14 Tage ist, auch ein eingefügtes Leerzeichen.
  `required_document_completed` belohnt den Klick auf „gelesen".

Orimora kennt keinen Verantwortlichen, kein Prüfdatum und keine Aussage „geprüft, stimmt noch".
„Eigentümer" ist heute stillschweigend der Ersteller (`documents.createdById`).

## Lösung in einem Satz

Jedes Dokument bekommt einen berechneten Pflegezustand, der sich auf die letzte Bestätigung durch
einen Menschen stützt; der Kaizen-Score fasst diese Zustände zusammen, und ein je Team schaltbarer
Pflegezyklus ergänzt Verantwortliche, Intervalle und Fälligkeiten.

## Grundsätze

1. **Der Zustand beschreibt Dokumente und belohnt keine Personen.** Daraus folgen die Regeln gegen
   Fehlanreize weiter unten.
2. **Das Datenmodell ist immer da, der Prozess ist schaltbar.** Ein Schalter je Team blendet
   Oberfläche, Fälligkeitsliste und Benachrichtigungen ein oder aus. Es gibt nur einen Codepfad für
   die Daten.
3. **Eine Formel in beiden Betriebsarten.** Der Score funktioniert ohne Pflegezyklus und wird mit
   ihm nur genauer.
4. **Nachweise von Anfang an belastbar.** Jede Bestätigung speichert Person, Zeitpunkt und Stand
   und erzeugt ein Audit-Ereignis. Darauf setzt die spätere Compliance-Stufe auf, ohne Migration.

## Begriff „Stand"

Ein Stand bezeichnet den **Textkörper** eines Dokuments zu einem Zeitpunkt. Titel, Tags und
Stammdaten gehören nicht dazu; die Oberfläche und die Doku sagen das ausdrücklich.

Gespeichert werden drei Angaben:

- `contentHash`: SHA-256 über den gespeicherten Inhalt (`documents.content`, kanonisch
  serialisiert). Immer vorhanden. Er belegt, welcher Inhalt bestätigt wurde, und macht „seit der
  Bestätigung unverändert" prüfbar.
- `bodyVersion`: der Zähler, den jeder Schreibweg des Textkörpers erhöht. Immer vorhanden.
- `atSeq`: Position im Änderungsverlauf (`document_updates.seq`). Nur vorhanden, wenn das Dokument
  einen Verlauf hat. Nur mit `atSeq` lässt sich der bestätigte Text später wiederherstellen.

`atSeq` allein trägt nicht, weil nicht jedes Dokument einen Verlauf hat (Prüfung vom 2026-12-24):

- Ein Dokument, das über REST, MCP, Import oder Vorlage mit Inhalt angelegt und nie im Editor
  geöffnet oder über den Body-Port geändert wurde, hat keinen Eintrag in `document_updates`.
- Der Schreibweg des eigenständigen stdio-MCP-Prozesses (`legacy-body-write.ts`) schreibt für
  nicht kollaborative Dokumente gar keinen Verlauf.
- Ein Verlaufseintrag kann verworfen werden (zu groß oder ungültig); der Verlauf bleibt dann
  hinter dem Dokument zurück und es gibt nur einen Fehler im Serverprotokoll.

Zwei verbindliche Regeln für die Bestätigung:

1. **Erst speichern, dann bestätigen.** Änderungen aus dem Editor werden verzögert gespeichert.
   Die Bestätigung läuft deshalb unter der Speichersperre des Dokuments und lässt offene
   Editor-Änderungen zuerst festschreiben (`settleEditorChanges`), sonst bestätigt jemand einen
   älteren Stand als den auf dem Bildschirm.
2. **Bereinigung alter Deltas** (im Schema als „Phase 2b" vorgesehen, nicht gebaut): Jede
   Position, auf die eine Prüfbestätigung oder später eine Lesebestätigung zeigt, bleibt
   rekonstruierbar, so wie heute die benannten Versionen (`document_checkpoints`).

Für die spätere Compliance-Stufe kann eine Bestätigung zusätzlich einen Verlaufseintrag
erzwingen (Grundstand mit Herkunft `system`), damit `atSeq` nie leer ist. In Stufe 1 und 2 ist das
nicht nötig.

## Stufe 0: Verlauf und Audit für jeden Schreibweg

Freigegeben am 2026-12-25. Läuft vorab in getrennten PRs und hängt nicht an den Entscheidungen
E1 bis E9. Grund: Agenten und Schnittstellen schreiben künftig mehr als die Oberfläche. Ohne
vollständigen Verlauf und ohne Audit weiß niemand, wer was wann geändert hat, und die Nachweise
aus Stufe 1 hätten keine Grundlage.

Ausgangslage am Code (2026-12-25): Änderungen über HTTP-MCP und REST v1 laufen über den
Body-Command-Port und schreiben den Verlauf in der Transaktion des Textes (`port-commit.ts`,
Herkunft `mcp` oder `rest`, Autor ist der Besitzer des Schlüssels). Die Lücken liegen woanders.

| Nr.  | Schritt                                                  | Lücke heute                                                                                                                                                                                     |
| ---- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S0-1 | OAuth-Client im MCP-Audit                                | `logMcpMutation` schreibt die Kennung der Access-Token-Zeile als `apiKeyId`. Sie wechselt mit jedem Token und führt nicht zum Client.                                                           |
| S0-2 | Audit-Ereignis für REST-Schreibzugriffe auf Dokumente    | MCP schreibt Audit-Ereignisse, REST v1 für Dokumente nicht.                                                                                                                                     |
| S0-3 | Akteur am Verlaufseintrag                                | `document_updates` kennt Nutzer und Herkunft, aber weder API-Schlüssel noch OAuth-Client. Mehrere Agenten eines Nutzers sind nicht unterscheidbar.                                              |
| S0-4 | Alle Autoren eines Speicherfensters am Eintrag           | Der Editor schreibt je Fenster (2 s, höchstens 10 s) einen Eintrag und nennt nur den letzten Autor. `collab-authors.ts` kennt alle.                                                             |
| S0-5 | Grundstand-Eintrag beim Anlegen, Nachführung für Bestand | Anlegen mit Inhalt (REST, MCP, Import, Vorlage) schreibt keinen Verlauf. Der erste spätere Schreiber bekommt den ganzen Bestandstext zugeschrieben, weil sein Delta den vollen Zustand enthält. |
| S0-6 | Editor-Verlauf in die Commit-Transaktion                 | Der Editor schreibt den Verlauf nach dem Commit und außerhalb der Transaktion. Ein Fehler steht nur im Protokoll; der nächste Speichervorgang holt nach, aber unter dem dann aktiven Autor.     |
| S0-7 | Fehlgeschlagene Audit-Schreibvorgänge sichtbar           | Heute nur eine Warnung im Serverprotokoll. Soll: Zähler als Metrik und Hinweis im Administrationsbereich.                                                                                       |

### Festlegungen

- **Akteur (S0-1, S0-3).** Einheitlich zwei Felder: Art der Anmeldung (`session`, `api_key`,
  `oauth`) und Kennung (Schlüssel-ID bzw. OAuth-Client-ID, bei `session` leer). Im Audit in den
  Metadaten, am Verlaufseintrag als Spalten `actor_kind` und `actor_ref`. `actor_ref` ist kein
  Fremdschlüssel: Der Eintrag überlebt das Widerrufen des Schlüssels.
- **Autoren (S0-4).** Eigene Tabelle `document_update_authors` (`update_id`, `user_id`, beide mit
  Löschweitergabe) statt eines Arrays, damit eine Kontolöschung ohne Sonderpfad greift.
  `author_user_id` am Eintrag bleibt der Hauptautor. Keine Zuschreibung je Zeichen.
- **Grundstand (S0-5).** Umgesetzt abweichend vom ersten Entwurf: Der Grundstand entsteht beim
  **Laden** (`loadCollabInitialState`), nicht beim Anlegen. Hat ein Dokument mit Inhalt noch
  keinen Verlauf, schreibt das Laden unter der Zeilensperre einen Eintrag mit dem vorhandenen
  Text, Herkunft `system`, ohne Autor. Jeder Schreiber lädt das Dokument, bevor er es ändert;
  sein Eintrag enthält danach nur noch seine Änderung. Ein Weg deckt neue und alte Dokumente
  ab, ohne Massenlauf. Leere Dokumente bekommen keinen Eintrag.
  Gründe gegen „beim Anlegen": Ein Yjs-Zustand ab dem Anlegen würde jedes mit Inhalt angelegte
  Dokument für den stdio-Prozess ohne `ORIMORA_API_URL` unschreibbar machen (der Altpfad lehnt
  Dokumente mit Zustand ab). Ein Verlaufseintrag ohne Zustand würde beim späteren Laden nicht
  zum neu gebauten Zustand passen und den Text beim Abspielen verdoppeln.
  Folge: Der Anleger steht nicht als Autor des Anfangstexts im Verlauf. Wer angelegt hat, sagen
  `documents.created_by_id` und das Audit-Ereignis `document.create` (mit Akteur). Die Herkunft
  `import` bleibt unbenutzt. Schreibt der stdio-Altpfad, entsteht weiterhin kein Verlauf; seine
  Änderungen gehen beim ersten Laden im Grundstand auf.
- **Transaktion (S0-6).** Eigener Abschnitt „S0-6 im Einzelnen" unten.
- **Zurückgestellt:** Herkunft `ai` für übernommene KI-Vorschläge im Editor. Die Markierung käme
  vom Browser und wäre kein Nachweis; ein Nachweis verlangt, dass die Einfügung über den Port läuft.

Reihenfolge: S0-1, S0-2, S0-3 mit S0-4 (eine Migration), S0-5, S0-6, S0-7.

S0-7 umgesetzt: Jeder verschluckte Audit-Schreibfehler läuft über `auditBestEffort` und wird in
`services/audit-write-failures.ts` gezählt, als Metrik `audit_write_failures_total` (nach Aktion)
und je Team in Redis (Anzahl, erster und letzter Zeitpunkt, 30 Tage nach dem letzten Fehler
gelöscht). Die Admin-Audit-Seite zeigt daraus einen Hinweis. Redis statt Datenbank, weil die
Datenbank der übliche Grund für den Fehler ist. Das Protokoll nennt nur noch den Fehlercode: Die
Fehlermeldung enthielt bisher die Abfrageparameter, also IP-Adresse und User-Agent. Nicht erfasst:
Audit-Einträge, die innerhalb einer Transaktion geschrieben werden und mit ihr scheitern. Dort
scheitert auch die Aktion, es fehlt also nichts im Audit. Nur der Backup-Download behandelt den Audit-Eintrag als Pflicht (kein Eintrag, kein Download)
und steht im Gate `lint:audit-swallow` auf der Ausnahmeliste. Off-Site-Ziel,
Backup-Verschlüsselung und OAuth-Token schreiben best-effort: Dort ist die Aktion schon
geschehen, wenn der Eintrag scheitert, und ein Abbruch ließe etwa einen neuen Backup-Schlüssel
zurück, dessen privater Teil nie angezeigt wurde.
Nebenbefund aus der Review: Passkey-Registrierung, Abzeichen und Punkteregeln übergaben eine
Kennung, die keine UUID ist, als `resourceId`. Diese Audit-Einträge sind bisher immer still
gescheitert. Die Kennung steht jetzt in `metadata`.

### S0-6 im Einzelnen: Editor-Verlauf im Commit

Status: **Freigegeben am 2026-12-25, umgesetzt.** Berührt den Kernpfad, über den jeder getippte
Text gespeichert wird.

Nachträge aus vier Review-Runden zu PR #153. Sie verschärfen „Text vor Verlauf" und ändern zwei
Zeilen der Falltabelle unten:

- _Kein Schritt am Verlauf wirft mehr._ Verlaufsstand nicht lesbar, Delta nicht bildbar, Eintrag
  nicht schreibbar: In allen drei Fällen wird der Text gespeichert, ohne Eintrag. „Unbekannt" ist
  nicht „leer": Ein als leer angenommener Verlauf würde das ganze Dokument ein zweites Mal
  eintragen.
- _Vorübergehender Fehler nur im Eintrag._ Abweichend von der Tabelle wird der Text sofort
  gespeichert und ein weiterer Speichervorgang für den Eintrag geplant (gezählt wie jeder
  Wiederholungsversuch). Sonst könnte eine blockierte Verlaufstabelle nach 30 Versuchen Text kosten.
- _Der Eintrag bleibt geschuldet._ Nach einem verlorenen Eintrag merkt sich der Server, dass der
  Eintrag aussteht und wen er nennen muss, getrennt von den Autoren des laufenden Fensters. Der
  nächste Eintrag nennt sie, und ein Body-Command, der vorher kommt, schreibt nicht, solange
  Editor-Autoren offen sind oder ein Eintrag aussteht. So landet ihr Text nicht unter dem
  API-Akteur. Die Trennung ist nötig (Review 4): Zurück im Fenster bekämen sie beim nächsten
  Speichern noch einmal Punkte und fielen aus den Benachrichtigungen, auch für fremde Änderungen.
  Das gilt auch für ein Fenster ohne bekannten Autor.
- _Nachholen beim Laden._ Tippt niemand mehr, käme kein weiterer Speichervorgang. Das Laden bringt
  den Verlauf deshalb auf den Stand des gespeicherten Texts (Herkunft `system`). Das ist dieselbe
  Stelle wie der Grundstand aus S0-5, nur allgemeiner, und heilt auch alte Lücken durch den
  Lösch-Fehler. Scheitert es, öffnet das Dokument trotzdem.
- _Gelöschte Konten._ Die Autoren des Fensters werden vor dem Commit auf vorhandene Konten
  gefiltert. Vorher führte ein gelöschter letzter Autor dauerhaft zu „nur Zustand" (Altbefund).
- _Meldungen._ Erst nach dem Commit, und `fatal` nur einmal je Dokument, bis wieder ein Eintrag
  gelingt.

- _Gesamt-Commit scheitert dauerhaft._ Scheitert die gemeinsame Transaktion als Ganzes (etwa an
  ihrem COMMIT), wird der Text noch einmal allein gespeichert, mit dem alten Rückfall „nur
  Zustand". Der Eintrag bleibt offen.
- _Verlauf weiter als der Zustand._ Hält der Verlauf mehr als der gespeicherte Zustand, wird
  nichts angehängt (`Y.snapshotContainsUpdate`). Sonst entstünde bei jedem Laden ein neuer Eintrag.
- _Nachholen in eigener Transaktion, unter der Zeilensperre._ Das Laden bringt den Verlauf nach
  seiner eigenen Transaktion auf Stand, damit ein Fehler dort die Zustandszeile nicht zurücknimmt.
  Es sperrt dabei die Dokumentzeile wie jeder Schreiber (Review 4): Ohne Sperre könnte es bei
  einem Rolling-Deploy den Speichervorgang eines zweiten Prozesses halb lesen und dessen Text
  doppelt oder als `system` eintragen.
- _Ehrliche Meldung._ „Wird wiederholt" steht nur im Protokoll, wenn wirklich ein weiterer
  Speichervorgang geplant ist. Sonst gilt der Eintrag als verloren und wird gemeldet.
- _Nur melden, was fehlt._ Ein Speichervorgang ohne Änderung, ohne Autoren und ohne ausstehenden
  Eintrag meldet keinen verlorenen Eintrag, auch wenn der Verlaufsstand gerade nicht lesbar war.
  Speichert der Port selbst erneut (`settleEditorChanges`), gilt ein vorübergehender Fehler als
  wiederholt. Ein gespeicherter Zustand, der sich nicht dekodieren lässt, wird als solcher
  protokolliert, nicht als Verlaufsfehler.
- _Hingenommen:_ Wird ein Eintrag ohne Fehler abgelehnt (Delta zu groß oder ungültig), bleibt
  nichts geschuldet, wie schon bisher bei den Autoren des Fensters. Sonst bliebe der Port für
  dieses Dokument dauerhaft gesperrt.
- _Hingenommen:_ Scheitert die gemeinsame Transaktion dauerhaft und danach auch das Speichern
  allein, gibt es zwei Versuche und zwei Meldungen für denselben Vorfall.
- _Bewusst so:_ Solange der Eintrag eines Dokuments dauerhaft scheitert, scheitern dort auch
  Body-Commands (MCP, REST) mit 503. Der Port scheitert ohnehin, wenn er seinen eigenen Eintrag
  nicht schreiben kann.

Offen geblieben: Der ausstehende Eintrag steht nur im Arbeitsspeicher des Prozesses. Nach einem
Neustart holt das Laden den Text nach, dann aber als `system` ohne Autor. Kein Test, der den
Port selbst nach einem verlorenen Editor-Eintrag durchläuft (getestet ist der Speichervorgang,
den er dafür auslöst).

**Drei Fehler im heutigen Ablauf** (`storeCollabDocument`, danach `captureEditorUpdate`):

1. _Reines Löschen fehlt im Verlauf._ Belegt am 2026-12-25 mit einem Test, der heute scheitert
   (`history-capture.test.ts`, „should record a change that only deletes text"). Der Vergleich
   „schon protokolliert?" prüft nur den Zustandsvektor, und Löschen bewegt ihn nicht. Die
   Löschung landet erst mit der nächsten Einfügung im Verlauf, unter deren Autoren, oder nie.
   Ein Wiederherstellen auf den letzten Verlaufsstand brächte gelöschten Text zurück.
2. _Der Verlauf steht außerhalb der Transaktion._ Er wird nach dem Commit geschrieben. Ein Absturz
   dazwischen oder ein Datenbankfehler lässt den Verlauf hinter dem Text zurück.
3. _Das Delta stammt nicht aus dem gespeicherten Schnappschuss._ Es wird nach mehreren `await`s
   aus dem lebenden Dokument gebildet. Was in der Zwischenzeit getippt wurde, steht im Verlauf,
   bevor es gespeichert ist, und wird den Autoren des vorigen Fensters zugeschrieben.

**Neuer Ablauf**, unter der Speichersperre, die Hocuspocus schon hält:

1. Stand des Verlaufs lesen: Zustandsvektor **und** Löschmenge (Yjs-Snapshot des aus dem Verlauf
   aufgebauten Dokuments). Unter der Sperre schreibt niemand sonst in den Verlauf; der Port hält
   dieselbe Sperre.
2. Ohne `await` dazwischen: Autoren des Fensters nehmen, Schnappschuss ziehen, Delta gegen den
   Verlaufsstand bilden. „Nichts Neues" heißt: Snapshot des Dokuments gleich Snapshot des Verlaufs
   (`Y.equalSnapshots`), nicht mehr nur gleicher Zustandsvektor.
3. Eine Transaktion: `commitBody`, danach der Verlaufseintrag. Sperrreihenfolge wie beim Port
   (Sperre, `documents`-Zeile, `yjs_documents`, dann `document_updates`).
4. Nach dem Commit wie bisher: Gespeichertes melden, Verlaufs-Schnappschuss bei Bedarf,
   Nebenwirkungen.

**Der Text hat Vorrang vor dem Verlauf.** Der Verlaufseintrag läuft in einem Savepoint:

| Fall                                                  | Text                | Verlauf                                            | Meldung                               |
| ----------------------------------------------------- | ------------------- | -------------------------------------------------- | ------------------------------------- |
| Alles gelingt                                         | gespeichert         | geschrieben, atomar mit dem Text                   | keine                                 |
| Vorübergehender Fehler (Sperre, Verbindung), egal wo  | nicht gespeichert   | nicht geschrieben                                  | Warnung, neuer Versuch wie heute      |
| Verlaufseintrag scheitert dauerhaft                   | gespeichert         | fehlt, das nächste Fenster holt den Inhalt nach    | Fehler an den Error-Tracker (`fatal`) |
| Eintrag zu groß oder ungültig                         | gespeichert         | fehlt                                              | Fehler im Protokoll, wie heute        |
| Projektion lässt sich nicht schreiben („nur Zustand") | Zustand gespeichert | kein Eintrag, Autoren bleiben fürs nächste Fenster | `fatal`, wie heute                    |

Bewusst so: Ein Verlauf, der sich nicht schreiben lässt, darf das Speichern des Getippten nicht
verhindern. Holt ein späteres Fenster Inhalt nach, steht er unter dessen Autoren; das ist die
eine verbleibende Unschärfe und tritt nur nach einem gemeldeten Fehler auf.

**Schnitt im Code.** `history-capture.ts` bekommt drei Teile: Verlaufsstand lesen (asynchron),
Delta bilden (synchron, rein, gut testbar), Eintrag schreiben. `captureEditorUpdate` entfällt.
Neu ist `getLoggedCoverage` (Zustandsvektor und Snapshot); der Port nutzt weiter
`getLoggedStateVector`.
`commitBody` bleibt unverändert der einzige Schreiber der Projektion.

**Nicht Teil von S0-6:** Jedes Delta enthält die gesamte Löschmenge des Dokuments (Eigenschaft
von `Y.encodeStateAsUpdate`, gilt heute schon für Editor und Port). Bei sehr alten, viel
bearbeiteten Dokumenten wachsen die Einträge damit. Beobachten, nicht jetzt lösen.

**Tests:** der Lösch-Test; Delta aus dem Schnappschuss und nicht aus später Getipptem;
dauerhafter Fehler beim Verlaufseintrag lässt den Text gespeichert und meldet; vorübergehender
Fehler plant den ganzen Speichervorgang neu; „nur Zustand" schreibt keinen Eintrag; Port und
Editor zählen dieselbe Änderung weiterhin nicht doppelt.

## Stufe 1: Pflegezustand je Dokument

Gilt für jedes Team, unabhängig vom Schalter. Kein neuer Prozess, eine neue Handlung.

### Die eine neue Handlung: „Ist aktuell"

Der Knopf hieß bis beta.41 „Stimmt noch" und wurde am 2026-12-26 umbenannt.

Wer ein Dokument bearbeiten darf, kann bestätigen, dass der Inhalt noch stimmt, ohne ihn zu
ändern. Gespeichert werden Person, Zeitpunkt und Stand.

### Bezugszeitpunkt `verifiedAt`

`verifiedAt` ist der jüngere der beiden Zeitpunkte:

- letzte Prüfbestätigung,
- letzte inhaltliche Änderung durch die zuständige Person (ohne Pflegezyklus: Ersteller; mit
  Pflegezyklus: Verantwortlicher), **nur aus einer Sitzung** (Editor). Änderungen über
  API-Schlüssel oder OAuth-Client zählen nicht, auch wenn sie der zuständigen Person gehören: Eine
  stillschweigende Bestätigung soll heißen, dass ein Mensch den Text vor Augen hatte. Der Akteur
  steht seit Stufe 0 am Verlaufseintrag (`actor_kind`).

Änderungen durch andere verschieben `verifiedAt` nicht. Das Dokument zeigt dann „seit der letzten
Bestätigung von anderen geändert". Eine Änderung zählt nur, wenn sich der normalisierte Text
unterscheidet (Leerraum zusammengefasst); reine Formatierung zählt nicht.

**Festlegungen bei der Umsetzung:**

- Ein neues Dokument startet mit `verifiedAt` = Zeitpunkt des Anlegens, gleich über welchen Weg.
  Sonst wären von einem Agenten angelegte Dokumente vom ersten Tag an veraltet.
- Wiederherstellen einer früheren Version zählt nicht als stillschweigende Bestätigung, auch nicht
  aus einer Sitzung: Es läuft über den Body-Port, und der bestätigt nie. Wer eine alte Version
  zurückholt, bestätigt sie ausdrücklich.
- Der Zeitpunkt wird in der Transaktion des Body-Commits gesetzt (`commitBody`,
  `services/document-maintenance.ts`).
- Die Prüfbestätigung (`confirmDocumentReview`, `POST /api/documents.review.confirm`) hält den
  gespeicherten Stand fest: SHA-256 über den kanonisch serialisierten Inhalt, `bodyVersion` und
  die jüngste Position im Verlauf (`atSeq`, leer ohne Verlaufseintrag). Sie ändert das Dokument
  nicht (`updatedAt` bleibt). Mehrere Bestätigungen ergeben mehrere Einträge. Die Route nimmt nur
  Sitzungen an; die Bestätigung über API oder MCP ist nicht gebaut.
- Die eigenen Bestätigungen stehen in der Datenauskunft (`document_reviews.json`).
- „Seit der letzten Bestätigung geändert" beruht auf `documents.unverified_change_at`: Der
  Body-Commit setzt es bei der ersten Textänderung, die nicht bestätigt (andere Person, API,
  Agent), jede Bestätigung leert es. Der Hinweis nennt deshalb nicht „von anderen": Auch eine
  Änderung der zuständigen Person über einen API-Schlüssel löst ihn aus. Schreibwege außerhalb
  des Body-Commits (eigenständiger stdio-MCP-Prozess) setzen ihn nicht.
- Die Anzeige am Dokument (`DocMaintenance.svelte`) sehen alle, die das Dokument lesen dürfen;
  den Knopf „Ist aktuell" nur, wer es bearbeiten darf. Nach einer Bestätigung heißt es „Bestätigt
  … von …", sonst „Zuletzt geprüft …". Der Hinweis auf drei Bestätigungen in Folge vergleicht
  den Hash der letzten drei Einträge. Nicht bewertete Dokumente zeigen die Marke ohne Knopf.

### Horizont

Der Horizont ist die Zeit, nach der eine Bestätigung als überholt gilt:

1. Prüfintervall des Dokuments, wenn gesetzt,
2. sonst das der Sammlung,
3. sonst der Standard des Teams: 180 Tage, je Team einstellbar zwischen 30 und 730 Tagen. Unter 30
   Tagen wird die Bestätigung zum Durchklicken, über zwei Jahren sagt der Zustand nichts mehr.

**Start für Bestandsdokumente:** Beim Einschalten gilt für jedes Dokument ohne Bestätigung die
letzte inhaltliche Änderung als `verifiedAt`, gleich von wem. Das ist einmalig großzügiger als die
Regel oben, sonst wäre am ersten Tag alles veraltet und die Anzeige wertlos.

### Zustand und Wert

| Zustand        | Bedingung                          | Wert            |
| -------------- | ---------------------------------- | --------------- |
| aktuell        | Alter seit `verifiedAt` ≤ Horizont | 100             |
| überfällig     | Alter zwischen 1× und 2× Horizont  | 100 → 0, linear |
| veraltet       | Alter > 2× Horizont                | 0               |
| nicht bewertet | siehe Ausnahmen                    | kein Wert       |

Die Oberfläche zeigt Zustand und Begründung („bestätigt vor 40 Tagen von …, Horizont 90 Tage"),
nicht nur eine Zahl.

### Ausnahmen

Nicht bewertet werden: archivierte und gelöschte Dokumente, Vorlagen, die Sammlungen Eingang und
Journal des Teams sowie Sammlungen, die als „ohne Pflege" markiert sind. Wie viele Dokumente
ausgenommen sind, zeigt die Oberfläche neben dem Score an (siehe Fehlanreize).

### Kaizen-Score je Person

Der Score ist der Mittelwert der Werte aller bewerteten Dokumente, für die die Person zuständig
ist. Die Bestandteile „wieder angesehen", „verfeinert" und „frisch" entfallen. Die Karte auf der
Startseite zeigt Score, Zahl je Zustand und die Zahl der nicht bewerteten Dokumente.

**Festlegungen bei der Umsetzung** (`services/maintenance-score.ts`, `MaintenanceCard.svelte`):

- Die Karte hängt nicht an der Gamification: Sie erscheint auch, wenn das Team Punkte abgeschaltet
  oder die Person sich abgemeldet hat. Sie zeigt nur den eigenen Wert (E8).
- Archivierte und gelöschte Dokumente zählen gar nicht mit, auch nicht als „nicht bewertet":
  Archivieren ist erwünscht und soll die Zahl nicht aufblähen. „Nicht bewertet" zählt die
  Dokumente in ausgenommenen Sammlungen (markiert, Eingang, Journal).
- Die Karte nennt bis zu fünf überfällige oder veraltete Dokumente, die am längsten warten, mit
  Link. Eine eigene Listenseite kommt mit der Seite „Pflege".
- Der alte Score aus „wieder angesehen", „verfeinert" und „frisch" (`gamification/kaizen.ts`) ist
  entfernt.

### Übergeordnete Werte

Der Score ist kein Privatvergnügen: Wer einen Bereich führt, muss sehen, wo es hakt. Privat ist nur
die Zahl je Person. Darüber gibt es denselben Mittelwert auf drei Ebenen:

| Ebene    | Wert                                                                     | Wer sieht ihn                                            |
| -------- | ------------------------------------------------------------------------ | -------------------------------------------------------- |
| Team     | Mittelwert aller bewerteten Dokumente                                    | Administratoren                                          |
| Sammlung | Mittelwert der Dokumente der Sammlung                                    | Administratoren und wer die Sammlung verwaltet (`admin`) |
| Gruppe   | Mittelwert der Dokumente, deren Verantwortliche Mitglied der Gruppe sind | Administratoren; erst ab fünf Mitgliedern                |
| Person   | Mittelwert der eigenen Dokumente                                         | nur die Person                                           |

Jede Ebene führt in die Liste der betroffenen Dokumente. Kleine Einheiten werden faktisch zum
Wert einer Person: Bei Gruppen verhindert das die Mindestgröße; bei Sammlungen, in denen eine
Person alles verantwortet, wird es hingenommen und in der Doku benannt.

**Umgesetzt für Team und Sammlung** (`services/maintenance-overview.ts`, Seite `/maintenance`):

- Wer `settings.maintenance` hat, sieht den Team-Wert und jede Sammlung, die er sehen darf. Wer
  eine Sammlung verwaltet (`admin`, direkt oder über eine Gruppe), sieht nur deren Wert. Alle
  anderen bekommen 403.
- Die Werte sind Aggregate über alle bewerteten Dokumente der Einheit. Der Team-Wert schließt
  deshalb auch Dokumente in eingeschränkten Sammlungen ein, die die Person nicht lesen darf; ihre
  Namen und die Sammlung selbst erscheinen nicht.
- Die Liste darunter zeigt überfällige und veraltete Dokumente, die am längsten unbestätigten
  zuerst, höchstens 50, gefiltert über das Zugriffsprädikat im SQL. Filter nach Sammlung und nach
  zuständiger Person (E8); eine Sammlung außerhalb der eigenen Sicht ergibt eine leere Liste.
- Verlinkt von der Karte auf der Startseite und von Einstellungen › Pflege. Ein Eintrag in der
  Hauptnavigation fehlt noch.
- **Gruppen-Wert** (`services/maintenance-groups.ts`): Mittelwert über die Dokumente, deren
  zuständige Person Mitglied der Gruppe ist; in Stufe 1 ist das, wer das Dokument angelegt hat.
  Nur für Inhaber von `settings.maintenance`, nur für Gruppen ab fünf Mitgliedern des Teams.
  Systemgruppen (Admins, Editors, Members, Viewers) bekommen keinen Wert: Sie
  sind Rollen, keine Arbeitseinheiten. Die Liste lässt sich nach Gruppe filtern; eine Gruppe
  ohne Wert (zu klein, fremdes Team, fehlende Capability) ergibt eine leere Liste, damit sich
  die Mindestgröße nicht über den Filter umgehen lässt.
  Bekannte Grenze: Unterscheiden sich zwei Gruppen nur um eine Person, lässt sich deren Wert aus
  der Differenz schätzen. Wer `settings.maintenance` hat, sieht über den Filter „Zuständig"
  ohnehin die wartenden Dokumente je Person; hingenommen.

**Zurückgestellt: Gruppenleitung.** Gruppen tragen in Orimora Berechtigungen, haben aber keinen
Leiter. Der Gruppen-Wert ist deshalb zunächst nur für Administratoren sichtbar. Eine Rolle
„leitet die Gruppe" (sieht den Gruppen-Wert und die Pflegeliste der Mitglieder, ohne Administrator
zu sein) ist ein eigener Schritt und hat keine Priorität (Entscheidung vom 2026-12-25). Im Backlog:
`internal/backlog.md`, „Nach dem Launch: Gruppenleitung für den Pflegezustand".

### Dringlichkeit

Für Sortierung und das spätere Diagramm, nicht Teil des Scores: Überfälligkeit mal Nutzung.
Nutzung ist die Zahl der Personen, die das Dokument in den letzten 30 Tagen geöffnet haben
(`document_views`, ohne die zuständige Person) plus die Zahl eingehender Verweise (`backlinks`).

## Stufe 2: Modul Pflegezyklus

Je Team schaltbar, Standard aus (E4). Ausgeschaltet bleiben alle Daten erhalten
(Verantwortliche, Intervalle, Bestätigungen); gerechnet wird dann wieder mit dem Ersteller, und
beim Wiedereinschalten ist alles wieder da. Nichts schaltet sich von selbst ein: Administratoren
sehen einen Hinweis in den Team-Einstellungen und einmalig auf der Startseite, sobald das Team mehr
als ein Mitglied und mehr als etwa 50 Dokumente hat.

- **Verantwortlicher:** genau eine Person, getrennt vom Ersteller. Keine Gruppen (E3): Wer
  zuständig ist, soll eindeutig sein. Ist jemand überlastet oder weg, wird neu zugeordnet.
- **Prüfintervall:** am Dokument oder als Vorgabe der Sammlung. Kein Wert für Bestandsdokumente.
- **Vorgaben der Sammlung:** Standard-Verantwortlicher und Standard-Intervall für neue Dokumente.
- **Fälligkeitsliste:** eine Seite „Pflege" mit überfälligen und bald fälligen Dokumenten,
  sortiert nach Dringlichkeit.
- **Benachrichtigung:** eine Sammelnachricht je Woche an den Verantwortlichen, keine Nachricht je
  Dokument. Abbestellbar wie andere Benachrichtigungen.
- **Verwaiste Dokumente:** Wird das Konto des Verantwortlichen gesperrt oder gelöscht, fällt die
  Zuständigkeit auf die Vorgabe der Sammlung zurück; ohne Vorgabe erscheint das Dokument in einer
  Liste „ohne Verantwortlichen" für Administratoren.

Es gibt **kein manuelles Statusfeld**. „Aktuell", „überfällig" und „veraltet" ergeben sich aus
`verifiedAt` und Horizont. Ein Status wie „Entwurf" oder „abgelöst" gehört zum Redigat (Stufe 4)
und wird hier nicht vorweggenommen.

## Datenmodell

Neue Tabelle `document_reviews` (nur anfügen, nie ändern):

| Spalte           | Typ          | Bemerkung                                      |
| ---------------- | ------------ | ---------------------------------------------- |
| `id`             | uuid         |                                                |
| `documentId`     | uuid         | `on delete cascade`, wie der Änderungsverlauf  |
| `teamId`         | uuid         | in jeder Abfrage Teil der Bedingung            |
| `reviewerUserId` | uuid, null   | `on delete set null`                           |
| `reviewedAt`     | timestamptz  |                                                |
| `atSeq`          | bigint, null | Position im Verlauf; null ohne Verlaufseintrag |
| `contentHash`    | text         | SHA-256 des bestätigten Inhalts                |
| `bodyVersion`    | integer      |                                                |

Neue Spalten:

- `documents`: `ownerUserId`, `reviewIntervalDays`, `verifiedAt` (gepflegt beim Schreiben). Index `(team_id, owner_user_id)`, für Stufe 1
  zusätzlich `(team_id, created_by_id)`.
- `collections`: `defaultOwnerUserId`, `reviewIntervalDays`,
  `maintenanceExempt`.
- `teams`: `maintenanceCycleEnabled` (Standard `false`), `maintenanceHorizonDays` (Standard 180).

Migration: `verifiedAt` wird für Bestandsdokumente einmalig auf `updatedAt` gesetzt. Kein
Verantwortlicher und kein Intervall von Amts wegen.

Schreibwege: `verifiedAt` wird nur im Dokumenten-Service gesetzt (Bestätigung und Body-Schreibweg);
die Team-Spalten laufen über das Team-Repository.

## Rechte und Audit

- Bestätigen: Schreibrecht am Dokument. Mit Pflegezyklus zusätzlich: zuständig sein
  (Verantwortlicher) oder die Capability `document.review_any`.
- Verantwortlichen und Intervall am Dokument setzen: Schreibrecht am Dokument.
- Vorgaben der Sammlung: Capability `settings.maintenance` und Leserecht an genau dieser Sammlung
  (entschieden 2026-12-25: nicht wie Umbenennen, weil die Ausnahme eine Vorgabe ist und sonst
  jede Person mit Schreibrecht ihre Sammlung aus der Bewertung nehmen könnte). Umgesetzt für die
  Ausnahme „ohne Pflege": Eintrag im Menü der Sammlung (Seitenleiste), Route `POST
/api/collections.maintenance`, Audit-Aktion `collection.maintenance.change` mit altem und neuem
  Wert (nur bei tatsächlicher Änderung).
- Schalter und Horizont des Teams: neue Capability `settings.maintenance`. Umgesetzt für den Horizont:
  Seite Einstellungen › Pflege (`/settings/admin/maintenance`), Migration 0113 für die
  Capability-Prüfung der Datenbank, Audit-Aktion `team.maintenance.change` mit altem und neuem
  Wert (nur bei tatsächlicher Änderung). Administratoren haben die Capability über die
  Systemgruppe; für andere Gruppen lässt sie sich unter „Gruppen & Rollen" vergeben. Der
  Navigationseintrag erscheint für alle, die sie haben.

Beide Ebenen werden geprüft (Capability und Recht an genau dieser Ressource), die
Fälligkeitsliste filtert über das Zugriffsprädikat im SQL.

Neue Audit-Aktionen, jeweils mit altem und neuem Wert, wo es einen gibt:
`document.review.confirm`, `document.owner.change`, `document.review_interval.change`,
`collection.maintenance.change`, `team.maintenance.change`.

## Fehlanreize

| Fehlanreiz                                    | Gegenmaßnahme                                                                                                                                |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Durchklicken ohne zu lesen                    | Keine Sammelbestätigung; Bestätigung nur aus dem geöffneten Dokument; drei Bestätigungen in Folge ohne Änderung werden am Dokument angezeigt |
| Intervall entfernen oder strecken             | Ohne Intervall gilt der Horizont des Teams; Vorgaben setzt die Sammlung                                                                      |
| Dokumente aus der Bewertung nehmen            | Ausnahme nur je Sammlung; Zahl der nicht bewerteten Dokumente steht am Score                                                                 |
| Scheinänderung, damit ein Dokument frisch ist | Nur Änderungen am normalisierten Text zählen, und nur die der zuständigen Person                                                             |
| Aufteilen oder Löschen für die Quote          | Kein Gegenmittel; Archivieren alter Dokumente ist erwünscht                                                                                  |
| Wettbewerb um den Score                       | Keine Punkte, Abzeichen oder Ranglisten für Bestätigungen oder Score                                                                         |

Durchklicken lässt sich nicht verhindern, nur sichtbar machen. Die Doku sagt das offen.

Teamansichten zeigen Dokumente und Werte je Team, Sammlung und Gruppe, aber keine Vergleiche
zwischen Personen. Der persönliche Score ist nur für die Person selbst sichtbar; die Seite „Pflege“
lässt sich nach Verantwortlichem filtern, damit Administratoren umverteilen können.

## Schnittstellen

- **REST v1:** Die Dokument-Antwort erhält optionale Felder `verifiedAt`, `health`
  (`state`, `value`), `owner`, `reviewIntervalDays`. Neuer Endpunkt für die Bestätigung. Filter
  nach Zustand und Verantwortlichem. OpenAPI wird mitgezogen. Kein Bruch in v1.
- **MCP:** `get_document` gibt Zustand und `verifiedAt` zurück, damit ein Agent erkennt, dass er
  auf überholtem Wissen arbeitet. Kein Werkzeug zum Bestätigen; die Bestätigung bleibt eine
  Handlung von Menschen.
- **Export:** Der Kopf der Markdown-Dateien erhält `verified` und, wenn gesetzt, `owner`. Die
  Angleichung der beiden Exportwege läuft als eigene kleine Aufgabe.

**Umgesetzt in Stufe 1:** `GET /api/v1/documents/{id}` liefert `verifiedAt` und `health`
(`state`, `value`), ebenso `get_document` im MCP; die OpenAPI-Beschreibung ist nachgezogen. Der
Export schreibt `verified` in den Kopf jeder Markdown-Datei; beide Exportwege nutzen dafür jetzt
denselben Schreiber (`services/export-frontmatter.ts`) und tragen dieselben Felder. Listen,
Filter nach Zustand, `owner` und `reviewIntervalDays` kommen mit Stufe 2.

## Oberfläche

- Metazeile des Dokuments: Zustand als Marke mit Begründung, daneben „Ist aktuell".
- Startseite: neue Kaizen-Karte.
- Mit Pflegezyklus: Felder für Verantwortlichen und Intervall, Seite „Pflege", Einstellungen der
  Sammlung.
- Bedienbar bei 375 px, Ziele mindestens 44 px, alle Texte auf Deutsch und Englisch.

## Datenschutz

Prüfbestätigungen sind personenbezogen. Sie gehören in den persönlichen Datenexport und in die
Vorlage zur Auftragsverarbeitung. Bei Löschung eines Kontos bleibt die Bestätigung erhalten, die
Person wird entfernt. Zweck: Nachweis der Pflege. Aufbewahrung: so lange wie das Dokument.

Wer Nachweise länger als die Audit-Frist braucht (Standard 365 Tage, `AUDIT_RETENTION_DAYS`), stellt
sie höher; die Doku nennt das. Eine eigene Frist für Prüfbestätigungen kommt frühestens mit der
Compliance-Stufe.

Der Verzicht auf Personenvergleiche entschärft die Mitbestimmung (§ 87 Abs. 1 Nr. 6 BetrVG), ersetzt
aber keine Bewertung durch den Betreiber.

## Spätere Stufen

- **Vorbedingung für Stufe 3 (aus E7):** Sobald eine Lesebestätigung wiederholt werden kann, darf
  sie für das Abzeichen nur einmal je Dokument zählen.
- **E7 umgesetzt** (Migration 0112, `gamification/actions.ts` → `COUNT_ONLY_ACTIONS`): Die
  Handlung `required_document_completed` wird mit 0 Punkten erfasst, ohne Abklingzeit, Tageslimit
  und Serienbonus, gleich was eine Punkteregel sagt; die Regel ist gelöscht und lässt sich im
  Admin-Formular nicht neu anlegen. Bereits verdiente Punkte bleiben. Das Abzeichen
  `required_reading_10` („Well Read") ist verborgen (`badges.hidden`), bis es verdient ist, und
  bringt keine Bonuspunkte. `compliant_reader` und `fully_compliant` werden nicht mehr vergeben
  (`manual`, verborgen); wer sie hat, behält sie. Das Gate `check-gamification-actions.mjs` kennt
  die Regel: Eine solche Handlung braucht keine Punkteregel und darf keine haben.
- **Stufe 3: Lesebestätigung mit Stand.** Pflichtlektüre speichert denselben Stand; mehrere
  Bestätigungen je Person; erneute Bestätigung bewusst auslösbar.
- **Stufe 4: Redigat und Status.** Der Weg bis zur Veröffentlichung, eigenes Designdokument.
- **Diagramm.** Blasen je Dokument oder Sammlung: Nutzung gegen Zustand, Größe nach eingehenden
  Verweisen. Viel genutzt und veraltet ist kritisch. Reine Idee.
- **Compliance-Stufe.** Leseprotokoll für MCP und REST, Grundlage von KI-Ausgaben, verkettete
  Audit-Einträge. Je ein eigenes Modul je Team, Standard aus, mit eigenem Design und
  Bedrohungsmodell.

## Entscheidungen

| Nr. | Frage                                                       | Vorschlag                                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | Zählt eine Änderung der zuständigen Person als Bestätigung? | **Entschieden 2026-12-25:** Ja, nur Sitzung, nicht API/Agent                                                                                                                                                                                                                                                                    |
| E2  | Standard-Horizont des Teams                                 | **Entschieden 2026-12-25:** 180 Tage, je Team 30 bis 730 Tage; Bestand startet mit der letzten inhaltlichen Änderung                                                                                                                                                                                                            |
| E3  | Verantwortlicher: Person, Gruppe oder beides?               | **Entschieden 2026-12-25:** Nur eine Person. Gruppen führen zu weit; bei Bedarf wird neu zugeordnet                                                                                                                                                                                                                             |
| E4  | Pflegezyklus bei neuen Teams                                | **Entschieden 2026-12-25:** Aus, mit Hinweis für Admins; Ausschalten behält alle Daten                                                                                                                                                                                                                                          |
| E5  | Punkte für Bestätigungen?                                   | **Entschieden 2026-12-25:** Nein, auch keine Abzeichen oder Ranglisten; keine Sammelbestätigung; Hinweis nach drei Bestätigungen ohne Änderung                                                                                                                                                                                  |
| E6  | `knowledge_maintained` an eine echte Textänderung binden?   | **Entschieden 2026-12-25:** Ja, in Stufe 1; normalisierter Text muss sich unterscheiden; keine Mindestmenge; keine rückwirkende Korrektur. Offen als eigener Befund: ob `document_updated` und `document_updated_other` dieselbe Lücke haben (nicht geprüft)                                                                    |
| E7  | Punkte für `required_document_completed` behalten?          | **Entschieden 2026-12-25:** Nein, Punkte raus. Ein Abzeichen für gelesene Pflichtdokumente bleibt, als Überraschung: vorher nicht sichtbar, ohne Fortschrittsanzeige. Schwelle 10, keine Bonuspunkte. Es ersetzt „Compliant Reader“ (5) und „Fully Compliant“ (25); wer diese hat, behält sie, neu verdienen kann man sie nicht |
| E8  | Persönlicher Score für andere sichtbar?                     | **Entschieden 2026-12-25:** Nein. Admins sehen die Seite „Pflege“ mit Filter nach Verantwortlichem, aber keine Tabelle oder Rangliste je Person; der Score kommt nicht in die Punkte-Rangliste. Übergeordnete Werte je Team, Sammlung und Gruppe siehe „Übergeordnete Werte“; Gruppenleitung zurückgestellt                     |
| E9  | Werden Prüfbestätigungen mit dem Dokument gelöscht?         | **Entschieden 2026-12-25:** Ja, beim endgültigen Löschen (nicht im Papierkorb); das Audit-Ereignis bleibt bis zur Audit-Frist. Längere Nachweisfristen über `AUDIT_RETENTION_DAYS`, keine Sonderregel                                                                                                                           |

## Prüfung am Code vom 2026-12-24

Vier Punkte waren vor dem Code zu klären. Ergebnis:

**1. Hat jedes Dokument einen Verlauf?** Nein, siehe „Begriff Stand". Folge: `contentHash` ist die
tragende Angabe, `atSeq` ist optional. Zwei weitere Befunde aus derselben Prüfung:

- Der Autor eines Editor-Eintrags ist der Nutzer, dessen Verbindung gerade speichert
  („last writer per debounce", `history-capture.ts`). Arbeiten zwei Personen gleichzeitig, kann
  eine Änderung der falschen Person zugeschrieben werden. Für E1 heißt das: Ob eine Änderung „von
  der zuständigen Person" stammt, ist bei gleichzeitiger Arbeit unscharf. Das wird hingenommen und
  dokumentiert; die ausdrückliche Bestätigung ist davon nicht betroffen.
- Von den sechs Herkunftsarten im Schema werden nur vier geschrieben: `editor`, `mcp`, `rest`,
  `restore`. `import` und `system` sind definiert, aber unbenutzt.

**2. Kosten.** Lokal gemessen mit 200.000 Dokumenten in einem Team, 500 Sammlungen, Postgres 18:

- Score einer Person (500 eigene Dokumente) über einen Index `(team_id, owner_user_id)`: unter
  1 ms. Heute sind es vier Zählabfragen ohne passenden Index.
- Fälligkeitsliste des Teams, sortiert, erste 50: rund 76 ms mit vollständigem Durchlauf, weil der
  Horizont von der Sammlung geerbt wird und sich deshalb nicht indizieren lässt.

Folge: Der Index auf `verifiedAt` entfällt, stattdessen `(team_id, owner_user_id)` und für Stufe 1
`(team_id, created_by_id)`. Ein gespeichertes Fälligkeitsdatum wird nicht eingeführt; 76 ms bei
200.000 Dokumenten reichen. Die Messung lief ohne Zugriffsprädikat; das kommt in der echten
Abfrage dazu und ist vor der Umsetzung nachzumessen. Gruppen als Verantwortliche gibt es nicht (E3).

**3. Nutzung.** `document_views` wird nur beim Laden der Dokumentseite in der Oberfläche
geschrieben (`trackDocumentView`), eine Zeile je Person und Dokument mit dem letzten Aufruf.
„Personen in den letzten 30 Tagen" lässt sich daraus zählen. Nicht erfasst sind MCP, REST,
öffentliche Freigaben und veröffentlichte Seiten. Für Teams, die viel über Agenten lesen, ist die
Dringlichkeit damit zu niedrig. Folge: Die Dringlichkeit ist in Stufe 1 und 2 nur ein
Sortierkriterium und wird nicht als Zahl gezeigt. Für das Diagramm braucht es später einen
Zähler je Dokument und Tag ohne Personenbezug; das ist kein Leseprotokoll.

**4. Wer liest den Score?** Im Code nur die Startseite (`home/+page.server.ts` und
`+page.svelte`, dazu vier Texte je Sprache). Die Rangliste nutzt „Kaizen" nur als Kategorie von
Abzeichen, nicht den Score. Außerhalb des Codes beschreibt die Website den Score mit seinen vier
Bestandteilen und zeigt Bildschirmfotos davon (`orimora-homepage/src/i18n/book-de.ts` und
`book-en.ts`). Texte und Bilder dort müssen mit Stufe 1 neu entstehen. In der Doku gibt es keine
Seite zum Score.

## Tests

- Berechnung von Zustand und Wert an den Grenzen (genau Horizont, genau doppelter Horizont, ohne
  `verifiedAt`).
- Bestätigung: speichert Stand, erzeugt Audit-Ereignis, verweigert ohne Schreibrecht, verweigert
  im Papierkorb, verweigert Nichtzuständigen bei eingeschaltetem Pflegezyklus.
- Änderung durch andere verschiebt `verifiedAt` nicht; reine Leerraumänderung auch nicht.
- Ausgeschalteter Pflegezyklus: keine Fälligkeitsliste, keine Benachrichtigung, Score unverändert
  berechenbar.
- Fälligkeitsliste zeigt nur lesbare Dokumente (Zugriffsprädikat).
- Kontolöschung: Bestätigung bleibt, Person ist entfernt; Verantwortung fällt zurück.
