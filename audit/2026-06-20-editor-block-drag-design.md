# Design-Doc: Verschiebbare Blöcke im Editor (Drag-Handle) — Optionen & Entscheidung

- **Datum:** 2026-06-20
- **Branch:** `dev`
- **Status:** **Entschieden — Option 3** (dünner Handle auf `@atlaskit/pragmatic-drag-and-drop`).
  **v1 implementiert** (Move-Commands + Drag-Handle, Top-Level-Blöcke) — siehe §7 für
  Implementierungsstand, bewusste Limitierungen und Methodik-Vergleich. Dieses Dokument hält
  Kontext, Optionen und Begründung fest, damit die Entscheidung später nicht neu erarbeitet
  werden muss.
- **Auslöser:** „Können Blöcke (z. B. ein Bild einen Absatz nach oben) per Anfasser mit Maus
  **oder Touch** verschoben werden?"

---

## 1. Kontext (am Code verifiziert)

- **Editor:** TipTap **v3.23.4** auf ProseMirror (`@tiptap/pm`). StarterKit inkl. Dropcursor +
  Gapcursor (Drop-Visualisierung ist also vorhanden).
- **Collaboration:** **rohes `y-prosemirror`**, manuell verdrahtet in
  `src/lib/components/editor/collaboration-provider.ts` (`ySyncPlugin` / `yCursorPlugin` /
  `yUndoPlugin`), mit:
    - **dynamischen Imports** (`yjs`, `y-prosemirror`, `@hocuspocus/provider`) → SSR-Sicherheit +
      Lazy-Load; der Editor wird **ohne** Collab erzeugt, Plugins werden nach dem Connect via
      `editor.registerPlugin(...)` injiziert (`Editor.svelte`).
    - `StarterKit.configure({ undoRedo: isCollab ? false : undefined })` → bei Collab übernimmt
      yUndo; Toolbar-Undo/Redo über `yjs-history-registry`.
    - eigenem Cursor-/Selection-Rendering (`orimoraCursorBuilder` / `--user-color`).
- **`@atlaskit/pragmatic-drag-and-drop`** (+ `-auto-scroll`, `-hitbox`) ist **bereits Dependency**
  und **produktiv im Sidebar-Doctree** im Einsatz (`components/sidebar/dnd-tree.svelte.ts`,
  `DocTreeNode.svelte`) — läuft dort gut, inkl. Touch.
- **`block-embed`**-Node ist bereits `draggable: true`. Es gibt **keinen** globalen Block-Handle und
  **keine** „Block nach oben/unten"-Commands im Editor.
- **`@tiptap/extension-drag-handle`** (offiziell): Version **3.27.1**, Lizenz **MIT** (Registry
  verifiziert, **keine** `@tiptap/pro`-Abhängigkeit). Dependency: `@floating-ui/dom` (bei uns schon
  da). **Peer-Deps:** `@tiptap/y-tiptap`, `@tiptap/extension-collaboration`,
  `@tiptap/extension-node-range`, `@tiptap/core`, `@tiptap/pm` → die Extension ist **auf TipTaps
  offiziellen Collab-Stack ausgelegt** (collab-korrektes Positions-Mapping über y-tiptap /
  Yjs-Relativ-Positionen).

**Querschnitts-Erkenntnisse:**

- **Touch-Hold ist in JEDER Variante Eigenarbeit.** HTML5-Drag-and-Drop feuert auf Touch nicht; die
  offizielle Drag-Handle dokumentiert keinen Touch-Support (hover-/floating-ui-getrieben, maus-zuerst).
  **Korrektur zur ursprünglichen Annahme:** pragmatic-dnd ist **nicht** universell „touch-nativ" —
  es baut auf der **nativen HTML-DnD-API** auf (im Paket sichtbar an `is-safari-on-ios`-Sonderfällen).
  iOS-Safari-Long-Press funktioniert, **Android-Touch ist die schwache Stelle**. pragmatic-dnd ist
  damit immer noch die beste verfügbare Basis (und im Sidebar-Doctree erprobt), aber Touch bleibt
  Eigenarbeit — keine geschenkte Touch-Nativität.
- **Collab-Korrektheit beim Drop:** absolute PM-Positionen veralten, wenn ein anderer Nutzer
  _oberhalb_ editiert. Sauber ist die Umrechnung in **Yjs-Relativ-Positionen** (gibt es in
  `y-prosemirror` via `absolutePositionToRelativePosition` / `relativePositionToAbsolutePosition`
  und `ySyncPluginKey`). Alternativ: das kleine Zeitfenster akzeptieren (für kleine Teams
  vertretbar).
- **a11y:** Drag-only-Umordnung verletzt WCAG → es braucht zwingend einen Keyboard-Pfad
  (`Alt+↑/↓` „Block verschieben") + Announcements.
- **Live-Collab ist das riskanteste Subsystem** (Datenintegrität/Undo); laut früherem Audit dünne
  Testabdeckung. Eingriffe dort haben hohen Blast-Radius.

---

## 2. Optionen

### Option 1 — Offizielle Drag-Handle **forken** und umbauen (inkl. Touch)

Quelle vendoren; `y-tiptap` entkoppeln (auf `y-prosemirror`-Relativ-Positionen ummappen **oder**
weglassen); Touch-Hold + a11y + NodeView-Edge-Cases selbst bauen.

- **Pro:** keine Architektur-Migration (Collab unberührt); volle UX-Kontrolle; MIT-Basis (Start von
  laufendem Code); kleiner Blast-Radius.
- **Contra:** ihr besitzt editor-grade PM+Yjs-Positionscode; **Fork-Rot** (Upstream + y-prosemirror/
  v3-Upgrades manuell); Touch-Hold trotzdem komplett selbst; Basis ist **maus-/floating-ui-zentriert**
  — also Code, den man erst touch-ifizieren muss.

### Option 2 (Variante B) — Migration auf den offiziellen Collab-Stack, „sauberer v3-Stack"

`extension-collaboration` (+ `-caret`) + `y-tiptap` + `extension-node-range` statt manuellem
y-prosemirror-Wiring; Cursor/Undo neu, **SSR/Lazy neu lösen**; danach Stock-Drag-Handle.

- **Pro:** Stock-Handle + künftige collab-bewusste Extensions droppen rein; collab-korrekte
  Positionen „geschenkt"; langfristig weniger Eigencode; an TipTap-Standard ausgerichtet.
- **Contra:** **fasst Live-Collab komplett an** (hoher Blast-Radius, dünne Tests); **SSR/Lazy muss
  neu bezahlt** werden (genau der Grund für den rohen Weg); Re-Implementierung von bereits
  Funktionierendem (Cursor/Undo); großer, riskanter PR — die Drag-Handle ist nur der Vorwand, die
  Migration das eigentliche Projekt; Touch/a11y **trotzdem** Eigenarbeit.

### Option 3 — **Dünner eigener Handle auf `@atlaskit/pragmatic-drag-and-drop`** ✅ gewählt

Keinen Code forken, sondern einen kleinen Block-Drag-Handle auf **demselben pragmatic-dnd-Stack
bauen, der im Sidebar-Doctree schon produktiv läuft** (+ auto-scroll), gekoppelt an
ProseMirror-Node-Move-Transaktionen.

- **Pro:** **pragmatic-dnd ist der beste verfügbare Touch-Unterbau** (im Sidebar erprobt; aber
  native-HTML-DnD-basiert, nicht magisch touch-nativ — s. o.); **keine y-tiptap-Kopplung, keine
  Collab-Migration**; nutzt **vorhandene, erprobte Infra**;
  SSR/Lazy bleiben unverändert (pragmatic-dnd ist browser-only, in `onMount` montiert); kleiner
  Blast-Radius (Bug bricht nur Dragging).
- **Contra/Preis:** ihr besitzt die **„Position-bei-Drop"-Logik** selbst (`posAtCoords` am Drop;
  Collab-Korrektheit = Relativ-Position mappen **oder** Sekundenfenster akzeptieren); NodeView-
  Edge-Cases (Tabelle/Bild/Code) müsst ihr abgrenzen.

---

## 3. Entscheidung & Begründung

**Gewählt: Option 3.** Begründung:

1. **Touch** ist die eigentliche Anforderung und in 1 & 2 ohnehin Eigenarbeit — pragmatic-dnd ist
   dafür die beste verfügbare Basis (im Sidebar erprobt), nicht der maus-zentrierte Fork. (Aber:
   touch ist Eigenarbeit, nicht geschenkt — s. Querschnitts-Korrektur oben.)
2. **Kein Eingriff in Live-Collab** (das Hochrisiko-Subsystem) und **kein erneutes SSR/Lazy-Problem**.
3. **Wiederverwendung erprobter Infra** (der Sidebar-Handle „läuft super") statt neuer Kopplung an
   `y-tiptap`/`extension-collaboration`.

**Volle Migration (Option 2) ist unverhältnismäßig**, _nur_ um eine Drag-Handle zu bekommen. Sie
lohnt **ausschließlich**, wenn der offizielle Collab-Stack aus eigenem Recht gewollt ist (mehrere
künftige collab-bewusste Extensions, Wartungsentlastung) — dann als **eigenes** Migrationsprojekt
mit Characterization-Tests **vor** dem Umbau, nicht im selben PR wie die Drag-Handle.

**Vorab-Schritt (empfohlen):** zuerst **„Block nach oben/unten" als Command + Shortcut** ausliefern.
Deckt den Ursprungs-Use-Case („Bild einen Absatz hoch") vollständig ab, ist **maus-/touch-/keyboard-/
screenreader-tauglich** und liefert sofort den a11y-Pflicht-Pfad (den die Drag-Variante ohnehin
braucht). Drag-Handle dann obendrauf.

---

## 4. Umsetzungsskizze für Option 3 (für später)

1. **Move-Commands zuerst:** `editor.commands` „move block up/down" (PM-Transaktion: Node an
   `$from` finden, mit Nachbarblock tauschen) + Shortcuts (`Alt+↑/↓`) + Bubble-/Block-Menü-Buttons.
2. **Handle-UI:** Svelte-Overlay (in `onMount`, browser-only), das beim Hovern (Desktop) bzw. per
   **Long-Press** (Touch) einen Greifer an der linken Blockkante ausrichtet — Position via
   `view.coordsAtPos` / DOM-Rect des Blocks (oder `@floating-ui/dom`, schon vorhanden).
3. **Drag via pragmatic-dnd:** `draggable()` auf den Greifer; Drop-Ziel-Index über `posAtCoords` +
   `-hitbox` (zwischen Blöcken); **Auto-Scroll** über das vorhandene `-auto-scroll`-Paket.
4. **Move-Transaktion:** beim Drop eine PM-Transaktion (NodeRange/`ReplaceStep`) dispatchen, die den
   Block an die Zielposition verschiebt — **derselbe Pfad** wie die Move-Commands (DRY).
5. **Collab-Korrektheit:** Zielposition beim Drop als **Yjs-Relativ-Position** auflösen
   (`y-prosemirror` + `ySyncPluginKey`) — **oder** bewusst das Sekundenfenster akzeptieren
   (Entscheidung dann dokumentieren).
6. **a11y:** Greifer fokussierbar + ARIA; Keyboard nutzt die Move-Commands aus (1); Announcements.
7. **NodeView-Abgrenzung:** zunächst nur **Top-Level-Blöcke** verschiebbar; Tabellen-Zellselektion,
   Bild-Resize und Code-Block-Interaktionen nicht kapern; verschachtelte Listen = Phase 2.
8. **Lazy/SSR:** unverändert — kein yjs-Touch nötig; Handle ist reine UI-Schicht.

---

## 5. Risiken & offene Punkte

- **Drop-Präzision** über NodeViews hinweg (Tabellen, Bilder, Code) — Hitbox-Tuning nötig.
- **Touch:** Long-Press-Timing vs. Text-Selektion/Scroll auf Mobile (iOS-Quirks) — die klassische
  Stolperstelle; pragmatic-dnd mildert sie, löst sie nicht magisch.
- **Concurrent-Drag-Fenster** bei Collab (zwei Nutzer, ein Block) — akzeptiert oder via
  Relativ-Position entschärft.
- **Verschachtelung** (Listenelemente, Blockquote, Callout): klare Regeln „innerhalb Parent vs.
  herauslösen" — bewusst Phase 2.

---

## 6. Verworfen — zur Nachvollziehbarkeit

- **Option 1 (Fork):** sinnvoll nur, wenn man nah am offiziellen Look/Verhalten bleiben will und die
  y-tiptap-Entkopplung + Touch-Aufwand bewusst kauft. Für die Touch-Anforderung schlechtere Basis
  als pragmatic-dnd.
- **Option 2 (Collab-Migration):** nur als eigenständiges Architektur-Projekt rechtfertigbar, nicht
  als Mittel zum Zweck „Drag-Handle". Hauptkosten: gefährlichstes Subsystem anfassen + SSR/Lazy neu
  lösen + Cursor/Undo neu.

---

## 7. Implementierungsstand v1 (2026-06-20) — was gebaut wurde, bewusste Limitierungen, Methodik

### Was geliefert ist

- **`block-move.ts`** — DOM-freier, unit-getesteter Mover (`moveBlockToIndex` + `moveTopLevelBlock`)
  und die `BlockMove`-Extension mit Commands `moveBlockUp`/`moveBlockDown` und Shortcuts
  **`Alt+Shift+↑/↓`** (nicht plain `Alt+↑/↓` — das ist auf macOS Wort-Navigation im
  contenteditable). 12 Tests grün. Das ist der a11y-Pflichtpfad (Keyboard).
- **`block-drag-handle.ts`** — dünner Greifer auf `@atlaskit/pragmatic-drag-and-drop` (+ auto-scroll),
  **am Cursor-Block verankert** (Selection), zusätzlich hover-aware; Drop dispatcht **dieselbe**
  `moveBlockToIndex`-Transaktion (DRY mit der Tastatur). Discoverability: `title`/`aria-label` nennen
  den Shortcut.

### Zwei Implementierungs-Erkenntnisse (am laufenden Editor verifiziert)

1. **Greifbarkeit:** Der Greifer lebt im linken Margin, **außerhalb `view.dom`**. `view.dom`-Hover-
   Events lassen ihn in der Lücke verschwinden, bevor man ihn greift. Lösung: Verankerung an der
   **Cursor-Position** (überlebt Mausbewegung, funktioniert für Touch via Tap) + `document`-weiter
   `mousemove` mit „aktiver Zone" (Editor-Box + Greifer-Reach) statt `view.dom`-`mouseleave`.
2. **Drop-Targeting:** `view.posAtCoords` liefert **`null` im Padding/Gutter** (z. B. Drop unter dem
   letzten Block). Ersetzt durch **Block-Geometrie-Suche** (`dropTargetIndex`): über die
   Top-Level-Block-DOMs iterieren, Einfüge-Slot aus der Y-Koordinate (Midpoint-Regel) — robust auch
   im Leerraum.

### Bewusste Limitierungen (v1)

- **Nur Top-Level-Blöcke.** Cursor/Drag in einer Liste/Tabelle/Callout bewegt den **gesamten**
  Top-Level-Block (z. B. die ganze `bulletList`), **nicht** ein einzelnes `listItem`. Am Code-Pfad
  verifiziert: `bulletList` wird als Anker erkannt, ganze Liste verschieben funktioniert; Item-in-Liste
  ist außerhalb v1. **Akzeptiert** (nicht kriegsentscheidend), hier bewusst dokumentiert.
- **Touch:** Greifer wird per Cursor-Anker sichtbar (Tap in Block), aber das **Greifen** per Touch ist
  nicht garantiert (iOS-Long-Press wahrscheinlich ok, Android schwach — native-HTML-DnD, s. §1).
  Keine Pauschallösung; bewusst offen.
- **Collab-Drop-Fenster:** Drop nutzt absolute PM-Positionen (kein Relativ-Position-Mapping). Für
  kleine Teams akzeptiert (s. §5).

### Methodik-Vergleich (auf Wunsch — wie lösen es die etablierten Editoren?)

- **Offizielle TipTap-Extension (`@tiptap/extension-drag-handle`)** delegiert an **ProseMirrors
  natives Drag&Drop**: Dragstart setzt eine **`NodeSelection`** auf den Block → PM serialisiert ihn
  als `Slice` → Drop ruft **`dropPoint(doc, pos, slice)`** auf, das die **schema-gültige** Einfüge-
  stelle findet (inkl. verschachtelt). Block-Scope (`listItem` statt ganze Liste) liefert
  `@tiptap/extension-node-range`. Genau diese node-range/collab-Kopplung ist der Grund, warum die
  Extension nicht in unseren rohen y-prosemirror-Stack fällt (s. §1/§2).
- **Lexical (`LexicalDraggableBlockPlugin`)** macht es **konzeptionell wie wir**: Hover → nächsten
  **Top-Level-Block**, Drop-Indikator-Linie, **Midpoint-Regel** für davor/danach,
  `insertBefore/insertAfter`. Lexicals offizielles Plugin ist **ebenfalls bewusst top-level-only** —
  Item-in-Liste ist dort auch nicht out-of-the-box gelöst.
- **Einordnung:** Unser v1 = die **Lexical-Methodik**, ohne Fremd-Stack. Der saubere (nicht-hacky)
  Weg zu **Item-Granularität** ist **nicht** verschachteltes `delete+insert`, sondern `dropPoint` als
  reine Hilfsfunktion zu nutzen — Plan in §8.

---

## 8. Phase-2-Plan — Item-Granularität (verschachtelte Blöcke verschieben)

**Ziel:** Ein einzelnes `listItem` (und analog Blockquote-/Callout-Kind) verschieben statt immer den
ganzen Top-Level-Block. **Aufnehmbares Ticket.**

### Leitentscheidung (Methodik)

**pragmatic-dnd bleibt** (kein PM-natives Drag, kein `NodeSelection`-Pfad → das würde mit
pragmatic-dnd um den nativen Drag konkurrieren). Wir nutzen aus ProseMirror **nur `dropPoint(doc,
pos, slice)` als reine Funktion**: pragmatic liefert die Drop-Koordinaten, wir bilden den Quell-Slice
selbst und fragen `dropPoint` nach der **schema-gültigen** Einfügestelle. `dropPoint` ist über
`@tiptap/pm/transform` verfügbar (verifiziert) — **keine neue Dependency**. Damit übernimmt PM die
Schema-Validierung (Item bleibt Item, Herauslösen wird zu Paragraph etc.), statt dass wir nested
Index-Arithmetik selbst bauen (= der Frankenstein, den wir vermeiden).

### Schritte

1. **`block-move.ts` verallgemeinern** — neben `moveBlockToIndex` (top-level, bleibt) eine
   `moveNodeRange(state, fromPos, toPos)`:
    - Quell-Node-Range aus `fromPos` bestimmen (`NodeRange`/`$pos.blockRange`), als `Slice` schneiden.
    - Ziel über `dropPoint(state.doc, toPos, slice)` zur gültigen Position normalisieren; `null` → no-op.
    - `delete` der Quell-Range, dann `insert` des Slice an der nach dem Delete gemappten Zielposition
      (`tr.mapping.map`), Selektion auf den bewegten Node setzen. **DOM-frei, unit-testbar** wie jetzt.
2. **Greifer-Anker verallgemeinern** (`block-drag-handle.ts`) — statt fix `before(1)` den **tiefsten
   sinnvoll bewegbaren Block** unter Cursor/Pointer wählen: das ist der Block, dessen Parent mehrere
   gleichartige Kinder hat (Listenelement in Liste), sonst Fallback auf den Top-Level-Block. Greifer
   erscheint dann **pro Item**.
3. **Drop-Targeting auf echte PM-Position** — `dropTargetIndex` (Y→Top-Level-Index) ersetzen/ergänzen
   durch Y→`view.posAtCoords`/`coordsAtPos`-Suche, die auch **zwischen Items** eine Position liefert;
   diese Position geht in `dropPoint` (Schritt 1).
4. **UX-Regeln festlegen** (vor dem Code entscheiden, sonst Beliebigkeit):
    - Item in derselben Liste rauf/runter — **Pflicht**.
    - Item zwischen zwei Listen — wahrscheinlich ja (gleicher Typ).
    - Item **aus** der Liste herauslösen (neben einen Paragraph droppen) → wird zu Paragraph? Oder
      verboten? **Default-Vorschlag: verboten in Phase 2** (nur innerhalb Listen-Kontext bewegen),
      Herauslösen = Phase 3.
    - Verschachtelte Listen (Item mit Unterliste) — Slice nimmt den Teilbaum mit; via `dropPoint`
      schema-gültig, aber explizit testen.
5. **Drop-Indikator-Linie** — dünne Linie an der `dropPoint`-Position (statt nur Greifer-Highlight),
   damit das Ziel bei Items sichtbar ist. `coordsAtPos(dropPos)` → absolute Linie (wie `dropcursor`,
   aber für unseren pragmatic-Pfad).
6. **Tests** — `moveNodeRange`: Item rauf/runter, erstes/letztes Item, zwischen Listen, Item mit
   Unterliste, no-op (eigener Slot), ungültiges Ziel (`dropPoint`=null). DOM-frei mit Minimal-Schema
   (`bulletList`/`listItem`/`paragraph`).
7. **Keyboard mitziehen** — `moveBlockUp/Down` so erweitern, dass `Alt+Shift+↑/↓` mit Cursor in einem
   Item das **Item** bewegt (innerhalb der Liste), nicht die ganze Liste. Gleiche `moveNodeRange`-Basis.

### Risiken / offen

- **Herauslösen-Semantik** ist die Haupt-UX-Frage (s. 4). Phase 2 bewusst eng halten.
- **Collab:** unverändert die absolute-Position-Frage aus §5 (kein neues Problem, aber auch nicht
  gelöst).
- **Tabellen** bleiben außen vor (Zell-Selektion nicht kapern).

### Aufwand (Schätzung)

~**2–3 Tage** sauber + getestet (Schritte 1–3, 6, 7 + Live-Politur); ~**1 Tag** für einen rohen
ersten Wurf „Item rauf/runter in derselben Liste" ohne Drop-Linie/Herauslösen. Drag-UX braucht
Live-Iteration (v1 brauchte mehrere Runden für Greifbarkeit + Drop-im-Padding); Bandbreite eher nach
oben offen.
