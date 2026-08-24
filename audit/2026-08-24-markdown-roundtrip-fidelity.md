# Anforderungsdokument: Verlustfreier Markdown-Roundtrip (MD-1 … MD-9)

**Datum:** 2026-08-24 · **Status:** Umgesetzt inkl. Tester-/Kritiker-Pass (Commit f3c4a23 + Fix-Commit) · **Severity:** HIGH (stiller Inhalts- und Strukturverlust)
**Auslöser:** Nutzerfrage nach dem v1-Verlustschutz: „Als User hätte ich die Erwartungshaltung,
dass Callouts oder Formeln so oder so kein Problem darstellen." Berechtigt — der Guard ist ein
Notausgang, kein Zielzustand. Vorbedingung war eine vollständige Bestandsaufnahme statt
Baustelle-für-Baustelle.

---

## 1. Befund: der Verlust ist nicht Markdown, sondern fehlende Serialisierung

Im Serializer (`utils/markdown.ts`) existiert für `callout`, `blockMath`, `inlineMath` und
`mention` **kein einziger `case`** — sie fallen in den Default-Zweig. Der Code sagt es selbst:
_„Editor-only nodes … get a best-effort representation or are skipped."_ Mermaid, Fußnoten und
Task-Listen standen früher auf derselben Liste und überleben heute, weil jemand Serialisierung
**und** Rück-Normalisierung gebaut hat (`normalizeMermaidBlocksInDom` & Co.). Das Bauprinzip
existiert dreifach im Haus.

**Vollständige Matrix, gemessen** (48 Fälle: jeder Node + Mark mit realistischen Attributen,
Verschachtelungen, Prosa-Fallen). 20 sauber, 28 mit Abweichungen, in drei Klassen:

**Klasse 1 — Inhalt verschwindet:** Callout (wird Absatz), Formelblock (leerer Absatz),
Inline-Formel (verschwindet mitten im Satz), Erwähnung (verschwindet), Einbettung (wird Link),
Unterstreichung (wird zu **literalem `<u>Text</u>` im Dokument**), Kommentar-Anker.

**Klasse 2 — Struktur bricht:** Zeilenumbruch in einer Überschrift spaltet sie in zwei Blöcke;
Bild in einem Listenpunkt rutscht heraus; Liste in einer Tabellenzelle wird Fließtext; Tabelle
ohne Kopfzeile bekommt eine (Datenzellen werden Kopfzellen); verbundene Zellen verlieren Inhalt;
Tabellen-Ausrichtung und Spaltenbreiten weg; Buchstaben-Nummerierung wird numerisch.

**Klasse 3 — kosmetisch, bewusst toleriert:** Bildmaße, Link-Titel, Codeblock-Zeilenende,
interne Layout-Attribute (`tight`, Tabellen-Defaults). Ein Guard darauf würde jedes Bild und
jede formatierte Tabelle blockieren.

---

## 2. Zielmatrix — was welche Syntax bekommt

| #        | Inhalt                                       | Markdown-Syntax                       | Obsidian  | Rückweg                                  |
| -------- | -------------------------------------------- | ------------------------------------- | --------- | ---------------------------------------- |
| **MD-1** | Callout (`info/warning/danger/success/note`) | `> [!info]` + Zitatzeilen             | **nativ** | Blockquote mit `[!typ]`-Präfix → Callout |
| **MD-2** | Formelblock                                  | `$$\nLaTeX\n$$`                       | **nativ** | Absatz, der nur aus `$$…$$` besteht      |
| **MD-3** | Inline-Formel                                | `$LaTeX$`                             | **nativ** | Textscan, konservativ (s. §3)            |
| **MD-4** | Unterstreichung                              | `<u>…</u>` (wird bereits geschrieben) | ja        | Textscan → `underline`-Mark              |
| **MD-5** | Erwähnung                                    | `[@Label](orimora:mention/ID)`        | als Link  | Link mit `orimora:mention/`-Ziel         |
| **MD-6** | Einbettung                                   | `[Titel](URL "orimora:embed")`        | als Link  | Link mit Embed-Titel                     |
| **MD-7** | Umbruch in Überschrift                       | Leerzeichen statt `  \n`              | —         | entfällt (Überschrift bleibt heil)       |
| **MD-8** | Bild im Listenpunkt                          | `- ![alt](url)`                       | ja        | (Ursache erst zu klären)                 |
| **MD-9** | Tabellen-Ausrichtung                         | `\|:---\|---:\|`                      | ja        | `style=text-align` → `alignment`         |

**Bewusst verlustbehaftet (GFM kann es nicht):** Kommentar-Anker (IDs ohne Textentsprechung),
verbundene Zellen (`colspan`/`rowspan`), Spaltenbreiten, Blockinhalt in Tabellenzellen,
Buchstaben-Nummerierung, Tabelle ohne Kopfzeile (GFM erzwingt eine). Für genau diese Reste
bleibt der Fidelity-Guard zuständig — er schlägt danach im Alltag praktisch nicht mehr an.

---

## 3. Risiken und Gegenmaßnahmen

**Falsch erkannte Inline-Formeln** sind das Hauptrisiko: `$` kommt in Preisen vor. Regel daher
doppelt konservativ — direkt hinter dem öffnenden und vor dem schließenden `$` darf kein
Leerzeichen stehen, **und** der Inhalt muss mindestens ein LaTeX-typisches Zeichen (`\ ^ _ { }`)
enthalten. `5$ und 10$` und `Preis 5$-10$` bleiben damit Text. Der Matrix-Test pinnt das.

**Falsch erkannte Callouts:** Ein handgeschriebenes Zitat, das mit `[!` beginnt, würde zum
Callout. Akzeptiert — das ist die etablierte Obsidian-/GitHub-Semantik, der Nutzer erwartet es.

**Neue Abhängigkeiten:** keine. Alles läuft über den vorhandenen `normalize*InDom`-Mechanismus.

**Sicherheit:** Der Parser bleibt bei `html: false`; `<u>` wird nach dem Parsen aus dem
Textknoten rekonstruiert, nicht als HTML durchgereicht. Kein neuer HTML-Passthrough.

---

## 4. Akzeptanzkriterien

- Für jeden Eintrag in §2 gilt: Dokument → Markdown → Dokument ist **strukturell identisch**
  (Node-Typ, Attribute, Text), geprüft durch Deep-Diff.
- Die Markdown-Ausgabe ist Obsidian-lesbar: Callout als Hinweisbox, Formeln gerendert.
- Prosa-Fallen bleiben Prosa: `# Text`, `- Text`, `5$ und 10$`, `Preis 5$-10$`, `a * b`,
  `Datei_mit_unterstrich`, `Spalte | Spalte`.
- Die 20 heute sauberen Fälle bleiben sauber (keine Regression).
- `analyzeMarkdownFidelity` meldet für Dokumente mit Callout/Formel/Erwähnung/Einbettung/
  Unterstreichung anschließend **lossless** — der Guard schlägt nur noch bei den Resten aus §2 an.

---

## 4a. Nachträge aus dem Tester-/Kritiker-Pass

**Gefixt:**

- **HOCH:** Die Callout-Normalisierung setzte `textContent` und zerstörte damit den kompletten
  Kindbaum des ersten Callout-Absatzes — Fettung, Links, Code, Bilder und Inline-Formeln in der
  ersten Zeile verschwanden. Betraf auch den Eigen-Roundtrip, weil der Serializer genau diese
  Form erzeugt. Jetzt wird nur der Marker-Textknoten gekürzt.
- **HOCH:** Ein Obsidian-Callout-Titel (`> [!info] Titel`) wurde mit der ersten Body-Zeile
  verklebt. Er wird jetzt als eigener, fett gesetzter erster Absatz erhalten.
- **MITTEL:** Ein leeres `<u></u>` im Fließtext löschte umliegende Zeichen.
- **MITTEL:** Die Callout-Typen waren im Normalisierer dupliziert — ein sechster Typ wäre still
  als Blockquote gelandet. Jetzt eine gemeinsame Konstante aus der Extension.
- **NIEDRIG:** `MEANINGFUL_STRUCTURE` im Fidelity-Guard kannte die neuen Typen nicht.

**Bewusst akzeptiert (dokumentiert, vom Guard erkannt):**

- **Formelblock in einem Listenpunkt oder einer Tabellenzelle** wird zu Prosa. Ursache ist die
  Lazy-Continuation von markdown-it; die Konstruktion ist selten und der Guard schlägt an.
- **`$` innerhalb eines LaTeX-Terms** (`a$b^2`) bricht die Inline-Formel — kein Escaping.
- **Mehrzeiliges LaTeX mit Leerzeile** wird zerlegt.
- **Prosa, die wie Blocksyntax aussieht** (`# Text`, `- Text`, `> Zitat`, `---`, vier Leerzeichen
  Einzug), wird beim Zurückparsen zu Struktur. Das ist **Bestandsverhalten** des Serializers
  (er escaped nicht) und war im Akzeptanzkriterium §4 zu optimistisch formuliert — korrigiert:
  Nur die `$`-Fälle sind garantiert, der Rest ist unverändert wie vor MD-1…MD-9. Der
  Fidelity-Guard erkennt alle diese Fälle über den Textvergleich.

**Betriebshinweis:** Der git-Mirror und die Ordner-Pushes erzeugen für Dokumente mit Callouts,
Formeln, Erwähnungen oder Unterstreichungen ab jetzt anderes (korrektes) Markdown. Beim ersten
Lauf nach dem Deploy ist deshalb ein einmaliger großer Diff zu erwarten.

## 4b. Zweiter Kritiker-Pass (Sicherheit + Bestandsdaten)

**Gefixt:**

- **HIGH: Embed-Allowlist wurde über Markdown komplett umgangen.** `[T](https://evil.example/x
"orimora:embed")` erzeugte einen `blockEmbed` mit beliebiger `src` — also einen `<iframe>` —
  während der UI-Weg über `resolveEmbedUrl` (HTTPS + Provider-Allowlist) läuft. Betroffen waren
  alle Importpfade (MCP, v1-PATCH, ZIP-Import, Obsidian-Push). Der Normalisierer validiert jetzt
  über dieselbe Funktion; ein abgelehnter Link bleibt ein Link.
- **HIGH: LaTeX-Escapes wurden still zerstört und der Guard meldete `lossless`.**
  `\begin{matrix} a \\ b` kam als `a \ b` zurück. Ursache: die Formel-Erkennung lief als
  DOM-Pass **nach** markdown-it, das die Inline-Escapes da längst aufgelöst hatte. Formeln
  werden jetzt von einer eigenen Tokenizer-Regel (`markdown-math-plugin.ts`) aus der
  **Rohquelle** gelesen. Das behebt zugleich mehrzeiliges LaTeX mit Leerzeile (vorher zerlegt)
  und `\$` im Term.
- **HIGH-Folge: Der Guard war attributblind.** `analyzeMarkdownFidelity` verglich nur Typ-Zahlen
  und Text — `latex`, `src`, `source`, `alt`, `title`, `language` lebten in `attrs` und wurden nie
  geprüft. Jetzt werden inhaltstragende Attribute verglichen.
- **MEDIUM: Markdown-Injection über Attributtexte.** Ein Mention-Label oder Embed-Titel wie
  `x](https://evil.example) [y` schrieb einen vom Angreifer gewählten Link in die exportierte
  `.md` (ZIP-Export, Obsidian-Pull, git-Mirror), der dort als „@Name" gerendert wird. Link-Text
  und Link-Ziel werden jetzt escaped.
- **MEDIUM: Codeblock mit eigenem ```-Fence** zerlegte das Dokument in drei Blöcke. Fence-Länge
  richtet sich jetzt nach dem längsten Backtick-Lauf im Inhalt (Code und Mermaid).
- **MEDIUM: Link-`title` ging verloren** und wurde als `lossless` gemeldet — wird jetzt
  serialisiert.
- **LOW:** Obsidian-Falt-Marker (`> [!info]+ Titel`) landeten im Titel; `missingTypes` nannte
  Rausch-Typen (`text`, `paragraph`); die Testmatrix hatte `align`, `id`, `language`, `start`,
  `title` in der Noise-Liste und verdeckte damit genau die Attribute, um deren Erhalt es geht
  (jetzt nur noch `footnote.id`, dessen Default eine frische UUID ist).

**Weiter bewusst akzeptiert:**

- Ein Blockquote, dessen Text mit `[!info]` beginnt, wird zum Callout. Das **ist** die
  Obsidian-Syntax; auf den bewachten Pfaden meldet der Guard es, auf den Importpfaden ist es
  gewolltes Verhalten.
- Eckige Klammern im `alt` eines Bildes gehen verloren: markdown-it verwirft Escapes im
  Alt-Text. Kein Injektionsrisiko (kein Link entsteht), und der Guard meldet es, seit `alt`
  ein Inhaltsattribut ist.
- `inlineMath` ohne LaTeX-typisches Zeichen (`$n$`) wird beim Zurücklesen zu Text. Die
  Heuristik ist bewusst streng, damit „5$ und 10$" Prosa bleibt. Guard meldet es.
- `hardBreak` in einer Überschrift ist ein **Knotenverlust**, kein erhaltener Umbruch — der
  Text bleibt, der Umbruch wird zum Leerzeichen. Die Commit-Message von `f3c4a23`
  („line breaks in headings" unter „losslessly") ist an dieser Stelle zu stark formuliert;
  maßgeblich ist die Zielmatrix in §3.
- Ein `$` mitten im LaTeX-Term (`a$b`) bricht die Inline-Formel — kein Escaping.

**Offen, außerhalb dieses Pakets:** `svelte.config.js:22` setzt `frame-src: ['none']`. Damit
kann ein Block-Embed in der App gar nicht rendern — unabhängig von der Allowlist. Das ist ein
eigenständiger Bestandsfehler und braucht eine eigene Entscheidung.

## 5. Testplan

- **Roundtrip-Matrix als Dauergate** (`markdown-roundtrip.test.ts`): alle 48 Fälle aus der
  Bestandsaufnahme plus die neuen; Deep-Diff mit Ausnahmeliste für Klasse 3. Fällt jemand in
  Zukunft aus der Fidelity, bricht dieser Test.
- Unit-Tests je Richtung (Serialisierung erzeugt die erwartete Syntax; Parser erkennt sie).
- Guard-Gegenprobe: Dokumente aus §2 sind nach der Umsetzung `lossless`.
- Bestehende Suiten (2178 Unit) bleiben grün.

---

## 6. Kritiker-/Tester-Pass (nach der Umsetzung, unabhängig, mit eigenen Testläufen)

Je ein Prüfer für (a) Serialisierung/Parsing-Korrektheit, (b) False-Positive-Risiko und
Sicherheit, (c) Regressionen im Bestand. Auftrag: **selbst testen**, nicht nur lesen.
Leitfragen: Welche realen Dokumente brechen? Was passiert bei verschachtelten Kombinationen
(Callout in Liste, Formel in Tabellenzelle, Erwähnung in Überschrift)? Kann eine der neuen
Textscan-Regeln Inhalte zerstören, die vorher sicher waren? Ist der Parser weiterhin frei von
HTML-Passthrough? Bleibt die Fidelity-Messung ehrlich (keine Selbstbestätigung)?

---

## 7. Reihenfolge

1. **MD-1 + MD-2 + MD-3** (Callout, Formeln) — der größte Alltagsnutzen.
2. **MD-4 + MD-7 + MD-8 + MD-9** (Unterstreichung, Überschrift-Umbruch, Bild in Liste, Ausrichtung).
3. **MD-5 + MD-6** (Erwähnung, Einbettung — Kunst-Syntax).
4. Matrix-Test als Dauergate, dann Kritiker-Pass, dann Rollout.
