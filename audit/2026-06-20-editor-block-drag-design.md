# Design-Doc: Verschiebbare Blöcke im Editor (Drag-Handle) — Optionen & Entscheidung

- **Datum:** 2026-06-20
- **Branch:** `dev`
- **Status:** **Entschieden — Option 3** (dünner Handle auf `@atlaskit/pragmatic-drag-and-drop`).
  Noch **nicht implementiert**; dieses Dokument hält Kontext, Optionen und Begründung fest, damit
  die Entscheidung später nicht neu erarbeitet werden muss.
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

- **Pro:** **pragmatic-dnd ist touch-nativ** (bester Touch-Unterbau, exakt die Touch-Anforderung);
  **keine y-tiptap-Kopplung, keine Collab-Migration**; nutzt **vorhandene, erprobte Infra**;
  SSR/Lazy bleiben unverändert (pragmatic-dnd ist browser-only, in `onMount` montiert); kleiner
  Blast-Radius (Bug bricht nur Dragging).
- **Contra/Preis:** ihr besitzt die **„Position-bei-Drop"-Logik** selbst (`posAtCoords` am Drop;
  Collab-Korrektheit = Relativ-Position mappen **oder** Sekundenfenster akzeptieren); NodeView-
  Edge-Cases (Tabelle/Bild/Code) müsst ihr abgrenzen.

---

## 3. Entscheidung & Begründung

**Gewählt: Option 3.** Begründung:

1. **Touch** ist die eigentliche Anforderung und in 1 & 2 ohnehin Eigenarbeit — pragmatic-dnd ist
   dafür die beste Basis (touch-nativ), nicht der maus-zentrierte Fork.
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
