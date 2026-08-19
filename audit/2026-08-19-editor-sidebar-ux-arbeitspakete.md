# Anforderungsdokument: Editor- & Sidebar-UX-Verbesserungen (5 Arbeitspakete)

**Datum:** 2026-08-19 · **Status:** Umgesetzt 2026-08-19 inkl. Critic-Pässen (Commits e0b20a0 B/C, a16061a A, f99374b E, a4db540 D + Critic-Fix-Commit) · **Severity:** UX (kein Security-Impact außer AP-E-Randnotiz)
**Auslöser:** Nutzerfeedback Sebastian (2026-08-19) — fünf Beobachtungen aus dem täglichen
Arbeiten mit Sidebar und Editor.

Finding-IDs dieses Dokuments: **UX-A** (Kontextmenü „Neues Dokument"), **UX-B**
(Markdown-Paste wird nicht konvertiert), **UX-C** (Mermaid-Fences bei MD-Drop tot),
**UX-D** (Mermaid-Diagramme folgen dem App-Theme nicht), **UX-E** (Editor-Kontextmenü ohne
Kopieren/Ausschneiden/Einfügen).

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

**UX-A — Kein „Neues Dokument" in den Sidebar-Menüs.** Beide Menüflächen (Rechtsklick +
Kebab) werden aus je einer Quelle gebaut: `buildCollectionMenuItems.ts` /
`buildDocumentMenuItems.ts`. Die nötigen Aktionen existieren bereits — Sidebar
`submitNewDocument(collectionId, parentDocumentId)` und DocTreeNode `onAddSubdoc`
(heute nur als Hover-Button, `DocTreeNode.svelte:498`) — sind aber nicht in den Buildern
verdrahtet. Ein Sub-Dokument ist per Menü heute gar nicht erreichbar, per Hover-Button nur
mit Maus.

**UX-B — Markdown-Paste bleibt roh.** Zwei unabhängige Ursachen:

1. tiptap-markdowns Clipboard-Plugin parst eingefügten Text hardcoded mit `inline: true`
   (`node_modules/tiptap-markdown/dist/tiptap-markdown.es.js:931-937`). Inline-Syntax
   (`**fett**`) funktioniert, Block-Syntax (`#`-Headings, Listen, ```-Fences, Tabellen)
   bleibt roher Text.
2. Liefert die Copy-Quelle zusätzlich einen `text/html`-Flavor (VS Code, Obsidian,
   Browser), bevorzugt ProseMirror den HTML-Pfad — der Markdown-Parser läuft nie.

Der bestehende `PasteSanitizer` (priority 1000, Unicode-/CRLF-Normalisierung) ist davon
unabhängig und bleibt unverändert davor geschaltet.

**UX-C — Mermaid-Fences bei MD-Drop landen als toter Codeblock.** Der Datei-Drop-Pfad
(`image-upload.ts` → `insertMarkdownFromFile`) parst Markdown korrekt
(`mdStorage.parser` → HTML → `generateJSON`), wendet aber keine Mermaid-Normalisierung an:
```mermaid-Fences werden `codeBlock(language-mermaid)` statt `MermaidBlock`. Die
Umschreibung existiert bereits zweimal:

- Server/MCP: `normalizeMermaidBlocksInDom` (`src/lib/utils/markdown.ts:216`) — **nicht
  client-tauglich** (Modul importiert JSDOM top-level).
- Client/AI-Panel: `rewriteMermaidFences` (`ai-insert.ts:79`) — genau die richtige
  Wiederverwendung für Drop UND den neuen Paste-Pfad aus UX-B.

**UX-D — Mermaid ignoriert das App-Theme.** `mermaid-block.ts:22-33` initialisiert einmalig
mit statischem `theme: 'neutral'` (`securityLevel: 'antiscript'` + DOMPurify bleiben
unberührt). Kein Dark-Mode, keine Anbindung an das Zwei-Achsen-Theming
(Helligkeit `data-theme` × Palette `data-palette`); Diagramme bleiben in getönten
Workspaces generisch grau, im Dark Mode hell.

**UX-E — Editor-Kontextmenü ohne Clipboard-Aktionen.** `EditorContextMenu.svelte`
(bits-ui `ContextMenu`) bietet Duplicate / Turn-into / Copy-Link / Delete — keine
Kopieren/Ausschneiden/Einfügen-Items. Browser-Realität: Programmatisches **Einfügen** geht
ausschließlich über die async Clipboard-API (`navigator.clipboard.read()/readText()`) —
Chromium mit einmaligem Permission-Prompt, Safari mit Nutzergeste (Menüklick zählt),
älteres Firefox ohne `read()`. `execCommand('paste')` funktioniert in keinem Browser.
Kopieren/Ausschneiden sind unkritisch.

---

## 2. Lösungsdesign & Akzeptanzkriterien

### AP-A — „Neues Dokument" in beiden Sidebar-Menüs

**Design:** Je eine neue optionale Action in den Buildern: `onNewDocument(collectionId)`
(Collection) bzw. `onAddSubdoc(collectionId, docId)` (Dokument), als **erstes** Item, nur
bei `canWrite`. Verdrahtung in den vier Aufrufstellen (Collection/Doc × Context/Dropdown)
mit den existierenden Aktionen. Bewusst schlank: **nur Blanko-Dokument** — die
Template-Auswahl bleibt beim Plus-Button (`NewDocumentMenu`), damit das Kontextmenü nicht
zum Untermenü-Baum wird.

**Akzeptanz:**

- Rechtsklick auf Collection → „Neues Dokument" → Editor öffnet, Dokument liegt in dieser
  Collection. Identisch über Kebab.
- Rechtsklick auf Dokument → „Neues Unterdokument" → Editor öffnet, `parentDocumentId`
  gesetzt, Baum expandiert. Identisch über Kebab — damit ist Subdokument-Erstellung
  erstmals tastaturerreichbar (Shift+F10 → Menü).
- Ohne Schreibrecht erscheinen die Items nicht.
- Neue i18n-Keys in EN **und** DE (`sidebar_menu_new_doc`, `sidebar_menu_new_subdoc`).

### AP-B — Markdown-Paste als Blöcke konvertieren

**Design:** Neue Editor-Extension `MarkdownPaste` (eigene Datei, Priorität unter
`PasteSanitizer`), die `handlePaste` implementiert:

1. Text-Flavor aus dem Event lesen (auch wenn HTML-Flavor vorhanden ist).
2. Heuristik `looksLikeMarkdownBlock(text)` (pure Funktion, eigene Datei, unit-getestet):
   zählt Block-Signale — Fences, ATX-Headings, Listen-/Task-Marker, Tabellenzeilen,
   Blockquotes, Link-/Bild-Syntax; Schwelle: ≥ 2 Signale oder ≥ 1 Fence. Kein Treffer →
   `return false` (Standard-Paste unverändert, inkl. HTML-Flavor-Pastes aus Word & Co.).
3. Treffer → durch die AI-Panel-Pipeline (`markdownToSafeHtml` + `rewriteMermaidFences`
   aus `ai-insert.ts`, ggf. in ein gemeinsames Modul gehoben) → als Blöcke an der
   Cursor-Position einfügen.
4. `Shift+Mod+V` (Plain-Paste) umgeht den Handler ausdrücklich.

**Akzeptanz:**

- Ein komplettes MD-Dokument (Headings, Listen, Tabelle, `mermaid, `ts-Codeblock)
  gepastet → rendert als echte Blöcke inkl. lebendem Mermaid-Diagramm.
- `**fett** und *kursiv*` in einem Satz → weiterhin Inline-Konvertierung (Bestand).
- Normaler Fließtext ohne MD-Signale → verhält sich exakt wie heute.
- Paste aus Word/Google Docs (HTML-Flavor, kein MD) → unverändert wie heute.
- Codeblock-Inhalt gepastet, während der Cursor IN einem Codeblock steht → roh (kein
  Doppel-Parsing).

### AP-C — Mermaid-Normalisierung im Drop-Pfad (Paket mit AP-B)

**Design:** `insertMarkdownFromFile` wendet nach dem Markdown-Parse dieselbe
`rewriteMermaidFences`-Umschreibung an wie AP-B; Paste- und Drop-Pfad teilen sich die
Pipeline-Funktion. Bestandsdokumente mit bereits importierten toten
`language-mermaid`-Codeblöcken werden **nicht** migriert (out of scope; bei Bedarf
Follow-up „Codeblock → Diagramm umwandeln"-Aktion).

**Akzeptanz:** `.md`-Datei mit zwei Mermaid-Fences per Drag & Drop → beide rendern als
lebende Diagramme; übrige Codeblöcke bleiben Codeblöcke (inkl. Sprach-Label).

### AP-D — Mermaid folgt dem App-Theme

**Design:** `getMermaid()` initialisiert mit `theme: 'base'` + `themeVariables`, zur
**Renderzeit** aus den CSS-Tokens gelesen (`getComputedStyle(document.documentElement)`:
`--color-accent`, Flächen-, Text-, Border-Token; `darkMode` aus `[data-theme]` — bei
`system` über `matchMedia`). Diagramm-Hintergrund transparent (Fläche liefert die
Dokumentseite). Theme-Wechsel: ein `MutationObserver` auf `data-theme`/`data-palette` des
`<html>` triggert Re-Init + Re-Render aller sichtbaren Mermaid-NodeViews.
`securityLevel: 'antiscript'` + DOMPurify-Nachbehandlung bleiben unverändert (Kommentar im
Code erhalten). Kein Datenmodell-Impact — `source` bleibt die einzige gespeicherte Wahrheit.

**Akzeptanz:**

- Light/Dark-Umschaltung färbt bestehende Diagramme ohne Reload um.
- Palette warm/kalt: Diagramm-Akzente folgen `--color-accent`.
- Kontrast der Knoten-Beschriftungen ≥ 4.5:1 in beiden Modi (Stichprobe Flowchart +
  Sequence).
- Export-/Publish-Ansichten (falls sie Mermaid rendern) bleiben lesbar.

### AP-E — Kopieren/Ausschneiden/Einfügen im Editor-Kontextmenü

**Design:** Drei Items über dem bestehenden „Duplicate", Standard-Reihenfolge
Ausschneiden/Kopieren/Einfügen mit Shortcut-Hinweisen (⌘X/⌘C/⌘V) im Item:

- **Kopieren/Ausschneiden:** nur bei nicht-leerer Selektion aktiv (sonst disabled). Vor
  der Aktion Editor re-fokussieren (bits-ui-Menü stiehlt den Fokus), dann über die
  Clipboard-API mit ProseMirrors Clipboard-Serialisierung (`view.serializeForClipboard`),
  sodass Formatierung + text/html-Flavor erhalten bleiben; Ausschneiden löscht die
  Selektion in derselben Transaktion.
- **Einfügen:** `navigator.clipboard.read()` (HTML-Item bevorzugt, sonst Text durch die
  AP-B-Pipeline). API nicht vorhanden oder Permission verweigert → Toast
  „Bitte ⌘V / Strg+V verwenden" (Google-Docs-Muster). Kein stilles Nichtstun.
- Alle drei Items nur im editierbaren Modus (`viewMode`/readOnly → ausgeblendet bzw.
  Kopieren erlaubt, Ausschneiden/Einfügen nicht).

**Security-Randnotiz:** Clipboard-Lesen erfolgt ausschließlich auf explizite Nutzeraktion
(Menüklick); kein Hintergrund-Lesen, kein Logging von Clipboard-Inhalten.

**Akzeptanz:**

- Chromium: Alle drei Aktionen funktionieren (Einfügen nach einmaligem Permission-Prompt);
  formatierter Inhalt (fett, Liste) übersteht Kopieren → Einfügen ohne Verlust.
- Safari: Einfügen funktioniert über die Nutzergeste; Firefox alt: Toast-Fallback.
- Ausschneiden ohne Selektion: Item disabled.
- Read-only-Dokument: kein Ausschneiden/Einfügen.

---

## 3. Kritiker-Pass (nach Umsetzung, je Arbeitspaket)

Jedes AP durchläuft nach der Umsetzung einen eigenen Critic-Review (frischer Kontext, Code
lesen statt Diff glauben) mit diesen Prüffragen; Befunde werden vor dem Merge gefixt oder
begründet verworfen:

**Critic AP-A:**

- Erscheinen die Items wirklich in allen vier Flächen (Collection/Doc × Kontext/Kebab)?
- Capability-Gating: kann ein Viewer das Item sehen oder auslösen (auch per Shift+F10)?
- Kollidiert das neue erste Item mit bestehenden Testids/ArrowDown-E2E-Annahmen
  (`sidebar-context-menu.spec.ts` erwartet exakt 1 hervorgehobenes Item)?
- i18n: beide Sprachen vollständig, keine hardcodierten Strings?

**Critic AP-B/C (gemeinsam):**

- False-Positive-Risiko der Heuristik: 10 realistische Nicht-MD-Pastes (Chat-Nachricht,
  Adresse, Code-Einzeiler, URL-Liste, CSV-Zeile …) gegen die Heuristik laufen lassen —
  keiner darf konvertieren.
- Verliert der neue Pfad Inhalte gegenüber dem Alt-Verhalten (Fences mit `~~~`,
  verschachtelte Listen, Footnotes)?
- XSS: geht jeder eingefügte HTML-String durch DOMPurify (`markdownToSafeHtml`), auch im
  Drop-Pfad?
- Bleibt der MCP-/Server-Roundtrip (utils/markdown.ts) schema-kompatibel — entsteht
  Drift zwischen Client- und Server-Pipeline?
- Undo: ein Paste = genau ein Undo-Schritt?

**Critic AP-D:**

- Farbwerte: was passiert bei ungesetzten/ungültigen Tokens (Fallback-Kette)?
- Memory-Leak: wird der MutationObserver bei Editor-Destroy abgeräumt?
- Re-Render-Sturm: löst ein Palette-Wechsel pro Diagramm genau EIN Re-Render aus?
- Bleibt `securityLevel: 'antiscript'` + DOMPurify unangetastet?

**Critic AP-E:**

- Fokus/Selektion: Übersteht die Selektion den Menü-Roundtrip in allen drei Aktionen?
- Permission-Verweigerung: kommt der Toast wirklich (kein unhandled rejection)?
- Wird Clipboard-Inhalt irgendwo geloggt oder an den Error-Tracker geleakt?
- A11y: Items per Tastatur erreichbar, disabled-Zustände mit `aria-disabled`?

**Globaler Critic (einmal über das Gesamtpaket):** KI-Review-Checkliste der
Projekt-CLAUDE.md (tote Imports, Fehlerbehandlung, Edge Cases, kein `console.log`,
Responsive 375px für Menüs, Touch-Targets ≥ 44px) + File-Size-Ratchet (Editor.svelte 1187,
Sidebar.svelte 1604 — Anbauten gehören in eigene Module).

---

## 3a. Critic-Ergebnis (2026-08-19, vier unabhängige Reviews mit frischem Kontext)

**Gefixt (alle im Critic-Fix-Commit):**

- **B/C·F-1 HOCH:** LLM-Repair-Heuristiken (`looksLikeHtml`, `stripWrappingCodeBlock`)
  fraßen HTML-beginnende READMEs bzw. Fence-Marker → `llmHeuristics: false` für Paste,
  Drop und Menü-Paste; AI-Pfade unverändert. **F-2:** Task-Listen degradiert →
  markdown-it-task-lists + DOM-Normalisierung (Muster aus utils/markdown.ts). **F-4:**
  Heuristik verschärft (Fence nur paarig; Bullet/Ordered = ein Signaltyp; Blockquote kein
  Signal; Link nur mit URL-artigem Ziel; YAML-Wache) + 6 Critic-Fälle als Unit-Tests.
  **F-5/F-6:** `normalizePastedText` (ohne Heading-Blankline-Regel) für die neuen Pfade;
  Drop normalisiert jetzt ebenfalls.
- **E·H-1 HOCH:** Read-only zeigte das Custom-Menü (nach Editable-Toggle sogar mit
  Cut/Paste) → `stopImmediatePropagation` im Read-only-Zweig, natives Menü zurück.
  **M-1:** `view.serializeForClipboard` statt DOMSerializer (Slice-Kontext, leafText).
  **M-2:** Selektions-Snapshot vor dem async Write, Cut nur bei unveränderter Selektion.
  **M-3:** `formatShortcut('mod', …)` statt hardcodierter ⌘-Glyphen + `aria-hidden`.
  **N-1:** leeres Clipboard bekommt eigene Meldung statt „Zugriff nicht verfügbar".
- **D·HOCH-1:** Custom-Palette (`color-mix(...)`-Tokens unaufgelöst) hätte jedes Diagramm
  in den Fehlerzustand gekippt → Token-Auflösung per Probe-Element zu computed `rgb()`.
  **MITTEL-1/NIEDRIG-2:** effektiver Theme-Key enthält die aufgelösten Farben, Observer
  beobachtet auch `style` (Custom-Anker), `notify` dedupliziert per Key.
  **NIEDRIG-1:** Dark-Fallbacks exakt auf tokens.css. **NIEDRIG-3:** destroy invalidiert
  In-flight-Renders.

**Akzeptiert / notiert (kein Fix):** B/C·F-7 (html:true rendert eingebettetes HTML
sanitisiert — GitHub-README-Verhalten; `data-mermaid-block` im Paste erzeugt direkt einen
Diagramm-Node, gleiches Vertrauensniveau wie ein getippter Fence), F-8 (Client/Server-
Parser-Drift: Footnotes/mark/sub/sup nur serverseitig — Bestand), E·N-2 (Copy eines
reinen Bild-Nodes im Nicht-ClipboardItem-Fallback nicht möglich — fail-closed).

**Follow-ups (Vorbestand, nicht Teil dieses Pakets):** `canWrite = true` als
Sidebar-Prop-Default ist fail-open; `createDocument` validiert nicht, dass
`parentDocumentId` zur `collectionId`/zum Team gehört (Server-Hardening); Shift+F10 im
Editor hängt an `posAtCoords` mit Maus-Koordinaten (Tastatur-contextmenu degradiert zum
nativen Menü). AP-A-Critic sonst ohne Findings.

## 4. Testplan

| AP  | Unit                                                                                                                       | E2E (volle Suite läuft auf main)                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | `buildCollectionMenuItems.test.ts` / `buildDocumentMenuItems.test.ts`: Item vorhanden bei canWrite, fehlt ohne; Position 1 | `sidebar-context-menu.spec.ts`: Menü-Item → URL `/doc/`, Subdoc unter Parent sichtbar; ArrowDown-Test auf neue Item-Reihenfolge anpassen                |
| B   | `looksLikeMarkdownBlock`: ≥ 12 Positiv-/Negativ-Fälle; Pipeline-Test Markdown → JSON (Heading/Liste/Tabelle/Fence)         | `editor.spec.ts`: synthetisches Paste-Event mit MD-Dokument → `h1`, `ul`, `table` und Mermaid-Node im Editor; Fließtext-Paste unverändert               |
| C   | Pipeline-Test: ``mermaid-Fence → `data-mermaid-block`-Node, ``ts-Fence bleibt Codeblock                                    | bestehenden MD-Drop-Flow erweitern: Datei mit Mermaid-Fence → `[data-mermaid-block]` sichtbar                                                           |
| D   | Token-Resolver: Fallbacks bei fehlenden CSS-Variablen (pure Funktion)                                                      | Smoke: Diagramm einfügen, `data-theme` umschalten, SVG-Neurendering (Attribut/Farbwert) asserten                                                        |
| E   | —                                                                                                                          | Chromium mit `grantPermissions(['clipboard-read','clipboard-write'])`: Copy→Paste-Roundtrip mit Formatierung; Cut entfernt Selektion; disabled-Zustände |

Alle bestehenden Suiten (Unit 2062, E2E 64) bleiben grün; neue E2E-Tests folgen den
TD-2-Konventionen (Seed-Collection per Name, keine ungewarteten `isVisible()`).

---

## 5. Modell-Triage (nach Komplexität, konsistent zur Projekt-Modellstrategie)

| AP  | Komplexität | Modell     | Begründung                                                                                                        |
| --- | ----------- | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| A   | niedrig     | **Sonnet** | Mechanische Verdrahtung nach existierendem Muster, Aktionen vorhanden, klare Vorlage in den Buildern              |
| B   | hoch        | **Opus**   | Heuristik-Design, ProseMirror-Paste-Interna (Flavor-Präferenz, handlePaste-Rückgabesemantik), Undo-/Cursor-Kanten |
| C   | niedrig     | **Opus**¹  | ¹ Trivial, aber im selben Pipeline-Umbau wie B — getrennte Vergabe erzeugt nur Übergabe-Reibung                   |
| D   | mittel      | **Sonnet** | Design hier vollständig festgelegt (Token-Liste, Observer, Re-Init); Restrisiko nur Kosmetik                      |
| E   | mittel-hoch | **Opus**   | Browser-API-Matrix mit Permission-Pfaden, Fokus-/Selektions-Restore über Menü-Roundtrip, saubere Degradation      |

Kritiker-Pässe: jeweils das Modell der Umsetzung oder höher; der globale Critic auf Opus.

---

## 6. Reihenfolge & Aufwand

1. **AP-B + AP-C** (ein Umbau, größter Alltagsnutzen) — ~3–4 h inkl. Tests
2. **AP-A** (Quick Win) — ~1–2 h
3. **AP-E** — ~2–3 h
4. **AP-D** — ~2–4 h

Gesamt grob ein Arbeitstag. Ausrollen als atomare Commits pro AP (feat:/fix:), dev → main
nach grünem Gesamt-Critic.

---

## 7. Entscheidungen mit gewähltem Default (Einspruch vor Baubeginn möglich)

1. **AP-A:** Kontextmenü erzeugt nur Blanko-Dokumente; Template-Auswahl bleibt exklusiv
   beim Plus-Button. (Alternative: Untermenü mit Templates — verworfen, Menütiefe.)
2. **AP-B:** Heuristik statt „immer parsen" — Fließtext-Pastes dürfen sich nicht ändern;
   `Shift+Mod+V` bleibt der Ausweg in beide Richtungen.
3. **AP-D:** Diagramm-Hintergrund transparent; Palette wirkt nur auf Akzente/Kanten, nicht
   auf Knotenfüllungen (Lesbarkeit vor Deko).
4. **AP-E:** Kein Bild-Paste über das Menü in v1 (Clipboard-Bilder → Follow-up, hängt am
   Attachment-Upload-Pfad); Menü-Paste behandelt Text + HTML.
