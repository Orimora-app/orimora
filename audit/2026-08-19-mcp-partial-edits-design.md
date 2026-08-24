# Anforderungsdokument: Partielle MCP-Bearbeitung + Verlustschutz (MCP-A/B/C)

**Datum:** 2026-08-19 · **Status:** Umgesetzt inkl. Tester-/Kritiker-Pass (Commits 62e54b1 A, abb58d5 C, 4373257 B, + Critic-Fix-Commit) · **Severity:** HIGH (stiller Datenverlust) + MEDIUM (Lost Update)
**Auslöser:** Nutzer-Feedback über einen MCP-Client (Claude): Ein `update_document`-Vollpush mit
veraltetem Kontext hat Zwischenstände überschrieben. Der Client schlug `patch_document`
(old_str/new_str) + `expected_revision` vor. Die Voruntersuchung (2026-08-19) hat den Vorschlag
bestätigt, zwei seiner Annahmen widerlegt und einen gravierenderen Befund ergeben.

Finding-IDs: **MCP-A** (Markdown-Roundtrip zerstört Nodes), **MCP-B** (keine partielle Bearbeitung),
**MCP-C** (kein Änderungszähler, der Editor-Writes sieht).

---

## 1. Befunde (am Code verifiziert, teils empirisch gemessen)

**MCP-A — Jeder Body-Vollersatz zerstört heute still Inhalte.** `update_document` nimmt
ausschließlich Markdown (`server.ts:1172` → `resolveDocumentBody` → `markdownToTiptapJson`),
`get_document` liefert ausschließlich Markdown (`tiptapJsonToMarkdown`). Der Read-Modify-Write-
Zyklus läuft damit durch einen Flaschenhals, der schmaler ist als das Editor-Schema. Gemessener
Roundtrip (Probe über beide Funktionen, alle Schema-Nodes):

| Node/Mark                                           | vorher → nachher | Effekt                                  |
| --------------------------------------------------- | ---------------- | --------------------------------------- |
| `callout`                                           | 1 → 0            | wird zu einem normalen Absatz           |
| `blockMath`, `inlineMath`                           | je 1 → 0         | ersatzlos weg (Formeltext verschwindet) |
| `comment` (Mark)                                    | 1 → 0            | Kommentar-Verankerung weg               |
| `mention`                                           | 1 → 0            | ersatzlos weg                           |
| `blockEmbed`                                        | 1 → 0            | wird zu einem Link                      |
| `mermaidBlock`, Heading-`id`, Tabellen, Task-Listen | 1 → 1            | überleben                               |

Der MCP-Client kann diese Nodes weder sehen (get_document zeigt sie nicht) noch zurückschreiben —
der Verlust ist systemisch, nicht Bedienfehler. Der Body-Command Port hält das Prinzip explizit
hoch (_„the existing body is never round-tripped through Markdown"_); `update_document` bricht es.

**MCP-B — Bestehenden Text ändern/entfernen geht nur per Vollersatz.** Die partiellen Operationen
(`append_to_document`, `prepend_to_document`, `insert_after_heading`) können ausschließlich
_hinzufügen_. Jede Korrektur eines Satzes und jede Löschung erzwingt einen Vollpush — mit dem
vollen MCP-A-Verlustrisiko und der Notwendigkeit, den kompletten Bestand fehlerfrei mitzusenden
(Lost-Update-Fläche).

**MCP-C — `documents.revision` sieht Editor-Änderungen nicht.** Der Zähler wird nur in
`recordContentUpdate` erhöht. Der Collab-Mirror ruft ihn bewusst nicht auf
(`hocuspocus.ts:229`: _„deliberately without bumping the `revision` counter … must not create
revision/backlink churn"_), und der Editor hat seit dem Collab-Umbau keinen eigenen Content-Save
mehr. **Folge: Während im Editor gearbeitet wird, bleibt `revision` konstant.** Ein
`expected_revision`-Check hätte im gemeldeten Vorfall grünes Licht gegeben — der Vorschlag ist in
dieser Form untauglich und erzeugt falsche Sicherheit.

**Nicht-Befund (Korrektur am Vorschlag):** `update_document` ist kein dummer Überschreiber. Alle
Body-Writes laufen über den Body-Command Port, der per `updateYFragment` einen **strukturellen
Diff** auf dem Live-CRDT anwendet und CRDT-State, Projektion, Revision und History atomar flusht.
Das Lost-Update entstand, weil im gesendeten Zieltext die Zwischenstände fehlten — der Diff hat
sie korrekt als gelöscht interpretiert.

---

## 2. Ziele / Nicht-Ziele

**Ziele:** (1) Stillen Verlust strukturell verhindern. (2) Punktuelle Änderungen ohne Vollpush
ermöglichen. (3) Einen Änderungszähler, den _alle_ Schreibpfade erhöhen.

**Nicht-Ziele:** REST `/api/v1` bekommt in diesem Paket keine Patch-Route (der Port ist geteilt,
Nachziehen ist später ein Zweizeiler). Kein Umbau von `get_document` auf JSON-Ausgabe. Keine
Änderung an der Semantik von `documents.revision` (bleibt „gezählte Saves").

---

## 3. Lösungsdesign & Akzeptanzkriterien

### AP-A — Verlustschutz (Fidelity-Guard)

**Design:** Neues Modul `src/lib/server/mcp/markdown-fidelity.ts`:

- `MARKDOWN_LOSSY_TYPES` — die Node-/Mark-Typen, die den Roundtrip nicht überstehen
  (`callout`, `blockMath`, `inlineMath`, `mention`, `blockEmbed`, Mark `comment`).
- `findLossyNodes(content): string[]` — welche davon im konkreten Dokument vorkommen.
- Die Liste ist **selbstvalidierend**: ein Unit-Test fährt für jeden gelisteten Typ einen echten
  Roundtrip und verlangt Verlust, und für die nicht gelisteten (Mermaid, Heading-Anker, Tabellen,
  Task-Listen, Fußnoten) Erhalt. Erweitert jemand den Serializer, fällt die Liste auf.

`update_document` lehnt einen Body-Vollersatz ab, wenn das **bestehende** Dokument gelistete
Nodes enthält — mit Nennung der betroffenen Typen und Verweis auf `patch_document`. Notausgang:
`force: true` (bewusste Übernahme des Verlusts, wird im Audit-Log vermerkt).
`get_document` liefert zusätzlich `bodyFidelity: { markdownLossless: boolean, unsupportedInMarkdown: string[] }`.

**Akzeptanz:**

- Dokument mit Callout + Formel: `update_document(markdown=…)` → Fehler nennt `callout`,
  `blockMath`, empfiehlt `patch_document`; Dokument bleibt **unverändert**.
- Mit `force: true` geht derselbe Aufruf durch (Alt-Verhalten), Audit-Log führt `forced: true`.
- Dokument ohne solche Nodes: unverändertes Verhalten (kein Regressionsrisiko für Alltagsdocs).
- `get_document` meldet `markdownLossless: false` + Typenliste für betroffene Dokumente.

### AP-C — `bodyVersion`: ein Zähler, den alle Pfade erhöhen

**Design:** Migration `0101` (handgeschrieben, Journal-Eintrag idx 87):
`ALTER TABLE documents ADD COLUMN body_version integer NOT NULL DEFAULT 0`.
`persistContent` — der **einzige** Content-Writer (alle drei Pfade laufen dort zusammen) — erhöht
ihn im selben UPDATE. Damit zählt er echte Body-Änderungen inklusive Editor-Tippen, ohne die
`revision`-Semantik oder Backlink-Churn anzufassen (reiner Integer, keine Zusatzquery).
`get_document`, `update_document`, `patch_document` geben `bodyVersion` zurück; `update_document`
und `patch_document` akzeptieren optional `expected_body_version` → bei Abweichung ein
Konflikt-Fehler mit Ist-Wert, **ohne** zu schreiben.

**Ehrlichkeit über die Grenze (kommt so in die Tool-Beschreibung):** Der Collab-Mirror ist
debounced (2 s, max 10 s). In diesem Fenster kann eine Editor-Änderung existieren, die den Zähler
noch nicht erhöht hat. `expected_body_version` ist damit _best effort_ — es schließt die große
Lücke (Minuten bis Tage alter Kontext), nicht die letzten Sekunden. Die harte Absicherung für
punktuelle Änderungen ist die Anker-Prüfung in AP-B.

**Akzeptanz:**

- Editor-Änderung (Collab-Store) erhöht `bodyVersion`, lässt `revision` unverändert.
- MCP-Write erhöht beide.
- `update_document` mit veraltetem `expected_body_version` → Konflikt-Fehler, Dokument unverändert.
- Ohne den Parameter: unverändertes Verhalten (rückwärtskompatibel).

### AP-B — `patch_document` (old_str/new_str, strukturell)

**Design:** Neue _pure transform_ im Body-Command Port (`document-body-service.ts`), damit der
Patch gegen den **Live-CRDT-Zustand** läuft und alle nicht getroffenen Nodes unberührt bleiben:

1. Textprojektion des Dokuments aufbauen: pro Top-Level-Block der konkatenierte Text, Blöcke mit
   `\n\n` getrennt — plus Rückmapping auf (Blockindex, Offset).
2. `old_str` darin suchen. **0 Treffer → Fehler** (Anker weg = Konflikt, kein Schreiben).
   **>1 Treffer → Fehler** mit Trefferzahl (Aufrufer muss mehr Kontext geben) — außer bei
   `replace_all: true`.
3. **Fall Inline** (Treffer liegt vollständig in einem Textblock): nur die betroffenen Textknoten
   werden neu gebaut. Randstücke behalten ihre Marks; `new_str` erbt die Marks des ersten
   überschriebenen Zeichens. Alles andere im Block (und im Dokument) bleibt bitgleich.
4. **Fall Block** (Treffer überspannt Blockgrenzen): die vollständig oder teilweise betroffene
   Blockspanne wird durch `markdownToTiptapJson(new_str)` ersetzt; `new_str: ""` löscht sie.
   Damit sind „Blockquote entfernen" und „Absatz ersetzen" abgedeckt.
5. `new_str` ist im Inline-Fall Klartext (kein Markdown-Parsing — sonst könnte ein `*` im Text
   ungewollt formatieren); im Block-Fall Markdown. Das steht so in der Tool-Beschreibung.

Verdrahtung über **alle drei Transporte** (`McpBodyService`: in-process, guarded-legacy, remote)
plus den internen RPC-Endpunkt (`op: 'patch'` im Zod-Schema). Der guarded-legacy-Pfad wendet den
Patch auf der ProseMirror-JSON-Ebene an (nicht auf Markdown), bleibt aber wie gehabt für
kollaborative Dokumente gesperrt.

**Akzeptanz:**

- Satz in einem Absatz austauschen: nur dieser Absatz ändert sich; Callout, Formel, Mermaid,
  Kommentar-Mark im selben Dokument bleiben **unverändert** (JSON-Vergleich im Test).
- Fettung im Trefferumfeld überlebt (Marks der Randstücke).
- `old_str` nicht vorhanden → Fehler, kein Schreiben, `bodyVersion` unverändert.
- `old_str` mehrdeutig → Fehler mit Trefferzahl, kein Schreiben.
- Blockquote (`> …`) per `new_str: ""` entfernen → Block weg, Nachbarblöcke unberührt.
- Patch auf einem kollaborativ geöffneten Dokument wird über den CRDT angewandt und ist im
  Editor sofort sichtbar (kein Überschreiben paralleler Änderungen).

---

## 3a. Tester-/Kritiker-Ergebnis (drei unabhängige Prüfer, frischer Kontext, mit eigenen Testläufen)

Die Prüfer haben nicht nur gelesen, sondern eigene Proben gegen die Implementierung
gefahren. Vier HOCH-Findings — alle gefixt und mit Regressionstests gepinnt:

**Aus AP-B (`patch_document`):**

- **HOCH-1 (Datenverlust):** Der Cross-Block-Fall spliced Top-Level-Knoten, prüfte die
  Deckung aber nur auf Textblock-Ebene. Ein Anker über zwei Listenpunkte löschte die
  ganze Liste, über zwei Tabellenzellen die ganze Tabelle, über einen Callout-Absatz den
  ganzen Callout. **Fix:** Die Deckung wird jetzt über die gesamte Top-Level-Spanne
  geprüft — jeder betroffene Knoten muss vollständig im Anker liegen.
- **HOCH-2 (Datenverlust):** Textlose Knoten (Formel, Diagramm, Bild, Trenner) sind in
  der Textprojektion unsichtbar; zwei Absätze mit einer Formel dazwischen wirkten
  benachbart, der Splice nahm die Formel mit. Besonders perfide, weil `get_document`
  Block-Formeln gar nicht anzeigt. **Fix:** Eine Spanne, die einen Knoten ohne Text
  enthält, wird verweigert.
- Ebenfalls gefixt: hard breaks zählen jetzt als Zeilenumbruch (vorher unpatchbar +
  Phantomtreffer), überlappende Vorkommen gelten als mehrdeutig, Anker dürfen keine
  Emoji-Surrogatpaare zerschneiden, ein geleertes Dokument behält einen leeren Absatz,
  und `applyContentToYDoc` prüft jetzt mit `check()` (nicht nur `nodeFromJSON`, das
  Content-Expressions gar nicht validiert).

**Aus AP-A (Verlustschutz):**

- **HOCH-1 (Datenverlust):** Der Guard prüfte nur, ob bestimmte Node-TYPEN vorkommen.
  Eine Tabelle mit verbundener Kopfzelle verlor beim Roundtrip eine ganze Zelle —
  Guard sagte „lossless". **Fix:** `analyzeMarkdownFidelity` misst den echten Schaden
  (Roundtrip + Typ-, Text- und Struktur-Vergleich) statt einer gepflegten Liste zu
  vertrauen. Fängt damit auch Attributverluste (Bildmaße, Spaltenbreiten) und Prosa,
  die beim Zurückparsen Struktur GEWINNT („# Notiz" wird zur Überschrift).
- **HOCH-2 (angrenzender Prod-Bug, gefixt):** `getEditorSchema()` kannte `highlight`,
  `subscript`, `superscript`, `headingId` und `footnote` nicht, obwohl der Editor sie
  erzeugt und `utils/markdown.ts` sie parst. Folge: `nodeFromJSON` warf für solche
  Dokumente — jeder Port-Write (MCP, REST v1, Checkpoint-Restore) wäre gescheitert und
  der kollaborative Initial-State nicht baubar gewesen. **Fix:** Extensions ergänzt und
  eine Schema-Drift-Wache als Test (`editor-schema.test.ts`) eingezogen.
- **MITTEL (Datenverlust):** Der stdio-Legacy-Transport rundet bei `append`/`prepend`/
  `insert_after_heading` den BESTEHENDEN Body durch Markdown — dort wären Callouts still
  gestorben. **Fix:** Derselbe Fidelity-Guard sitzt jetzt davor (`LOSSY_BODY` mit
  Hinweis auf `ORIMORA_API_URL`).
- Rekursion in `findLossyNodes` iterativ (tiefe Dokumente warfen `RangeError`).

**Aus AP-C (`bodyVersion`):** keine HOCH. Gefixt: `content`/`text` aus
`UpdateDocumentInput` entfernt (hätte `persistContent` umgehen können — latentes Loch),
Konflikt-Envelope konsolidiert, ein whitespace-only Body meldet keinen stillen Erfolg
mehr, und die Parameter-Beschreibung sagt jetzt, dass der Lock nur für Body-Writes gilt.

**Bewusst akzeptiert (dokumentiert statt gefixt):**

- **TOCTOU bei `expectedBodyVersion`** (~25 ms Fenster, vom Prüfer reproduziert): Zwei
  exakt gleichzeitige Writes können beide den Check passieren. Für das Zielproblem
  (Minuten bis Tage alter Kontext) irrelevant; im In-Process-Pfad merged der CRDT
  ohnehin statt zu überschreiben. Ein CAS im UPDATE wäre der harte Fix — bei Bedarf
  nachrüstbar.
- **Der Guard liest die debounced Projektion** (2–10 s), nicht den Live-CRDT. Ein gerade
  im Editor entstandener Callout ist für ihn kurz unsichtbar. `patch_document` hat dieses
  Fenster nicht.
- Der Zähler zählt Store-Flushes, nicht semantische Änderungen (identischer Inhalt bumpt).

**Offene Follow-ups (nicht in diesem Paket):** Der Obsidian-Push über `/api/v1` ist ein
Markdown-Vollersatz mit demselben Schadensbild und bleibt ungeschützt (bewusstes
Nicht-Ziel §2); abgelehnte Writes erzeugen keinen Audit-Eintrag; `bodyVersion` wird von
v1-REST und der Cookie-Route nicht ausgegeben.

## 4. Testplan

| AP  | Unit                                                                                                                                                    | Integration / E2E                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A   | `markdown-fidelity`: Liste selbstvalidierend (Verlust für gelistete, Erhalt für nicht gelistete Typen); `findLossyNodes` auf verschachtelten Dokumenten | MCP-Toolpfad: Guard blockt, `force` lässt durch, Audit-Log-Feld gesetzt                                         |
| C   | `persistContent` erhöht `body_version`; Mirror erhöht ihn, `revision` nicht                                                                             | Konflikt-Pfad: veraltete `expected_body_version` → kein Schreiben                                               |
| B   | Pure Transform: Inline-Ersatz mit Mark-Erhalt, Block-Ersatz, Löschen, 0/mehrdeutige Treffer, Sonderzeichen, mehrzeilige `old_str`                       | Port-Test gegen echtes Y.Doc (Test-Server, Transaktions-Rollback): Patch auf Collab-Doc, Fremdnodes unverändert |

Regressionsgate: bestehende Suiten (Unit ~2094, E2E 71) bleiben grün; `yarn lint` inkl.
File-Size-Ratchet, `yarn check`, Prod-Build.

---

## 5. Kritiker-/Tester-Pass (nach der Umsetzung, unabhängig, frischer Kontext)

Je AP ein eigener Review, der **den Code liest UND aktiv gegen die Implementierung testet**
(eigene Proben/Testläufe, nicht nur Lektüre). Prüffragen:

**Critic A:** Ist die Lossy-Liste vollständig (Schema-Nodes durchgehen, nicht nur die gemessenen)?
Greift der Guard auch bei `text` statt `markdown`? Kann `force` versehentlich Default werden?
Bricht der Guard legitime Massen-Workflows (Import, git-mirror, Obsidian-Plugin) — laufen die
über denselben Toolpfad?

**Critic B:** Zerstört der Patch jemals Nodes außerhalb des Treffers (Property-Test mit
zufälligen Dokumenten)? Verhalten bei Treffern in Tabellenzellen, Listen, verschachtelten Blöcken,
im Mermaid-Source, in Code-Blöcken? Unicode/Zeilenenden/Whitespace-Normalisierung — findet
`old_str` das, was `get_document` ausgibt (Markdown-Escapes!)? Ist die Eindeutigkeitsprüfung
wirklich über das ganze Dokument? Race: zwei parallele Patches?

**Critic C:** Erhöht wirklich _jeder_ Pfad den Zähler (drei Aufrufstellen prüfen)? Erzeugt der
Mirror-Bump Schreiblast/Churn? Ist die Migration additiv und rollback-fähig? Ist die
`best effort`-Grenze in der Tool-Beschreibung ehrlich formuliert?

**Globaler Critic:** KI-Review-Checkliste der Projekt-CLAUDE.md, Autorisierung (jeder neue Pfad
prüft `assertResourceAccess` + AccessMap), Audit-Logging, kein PII in Logs, MCP-Tool-Beschreibungen
konsistent mit dem tatsächlichen Verhalten.

---

## 6. Modell-Triage

| AP  | Komplexität | Modell   | Begründung                                                                                              |
| --- | ----------- | -------- | ------------------------------------------------------------------------------------------------------- |
| A   | mittel      | Sonnet   | Klar umrissen; Risiko liegt in der Vollständigkeit der Liste, die der Test absichert                    |
| C   | mittel      | Sonnet   | Migration + Counter an genau einer Stelle; Semantik im Doc festgelegt                                   |
| B   | hoch        | **Opus** | Text-/Mark-Algorithmus auf ProseMirror-Struktur, drei Transporte, Konflikt- und Mehrdeutigkeitssemantik |

Kritiker-Pässe auf dem Niveau der Umsetzung oder höher; globaler Critic auf Opus.

---

## 7. Reihenfolge, Risiko, Rollback

**Reihenfolge:** A (stoppt den Schaden) → C (Infrastruktur, die B mitnutzt) → B (der eigentliche
Nutzen). Atomare Commits je AP.

**Risiko/Rollback:** A und B sind additiv (neues Tool, neuer Guard) — Rücknahme durch Revert ohne
Datenmigration. C fügt eine Spalte mit Default hinzu; ein Revert des Codes lässt die Spalte
unbenutzt stehen (kein Drop nötig, keine Datenverluste).

**Bewusst akzeptiert:** `expected_body_version` schließt das 2–10-Sekunden-Fenster des Mirrors
nicht (siehe AP-C). `patch_document` ersetzt im Block-Fall über `markdownToTiptapJson` — innerhalb
der ersetzten Blockspanne gelten damit dieselben Markdown-Grenzen wie bisher; unbeteiligte Blöcke
sind nicht betroffen.
