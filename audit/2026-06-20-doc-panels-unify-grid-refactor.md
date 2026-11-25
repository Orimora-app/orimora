# Plan: Dokument-Panels vereinheitlichen + Grid-Layout + Monolith-Refactor

- **Datum:** 2026-06-20
- **Branch:** `dev`
- **Status:** **Umgesetzt** — P1–P5 erledigt (auf `dev`, Gates grün). Abschluss-Review:
  `audit/2026-06-20-doc-panels-p5-review.md`. Prod-Deploy (`dev:main`) erfolgt nach lokalem
  Abnahme-Test durch den User.
- **Auslöser:** (1) User wünschen die rechte Dokument-Leiste **fixiert** (Content schrumpft) statt
  schwebendes Overlay; (2) manche wollen sie **dauerhaft offen**; (3) zwei separate rechte Leisten
  (`DocSidePanel` + `AiPanel`) sind redundant — „zwei Seitenleisten braucht kein Mensch"; (4) die
  Seite `doc/[id]/+page.svelte` ist mit **3305 Zeilen** ein Monolith (verletzt Single-Responsibility).

> Diese Aufgabe erfordert tieferes Reasoning (Layout-Architektur, Collab-empfindlicher Editor,
> großer Blast-Radius). Vorgehen: erst sauber zerlegen, dann Layout, dann Feature.

---

## 1. Architektur-Entscheidungen (mit Begründung)

### E1 — Refactor zuerst, dann Features

Der Monolith wird **vor** den Layout-/Feature-Änderungen in Komponenten + Stores zerlegt. Das ist
nicht nur Hygiene: Es **senkt das Grid-Risiko entscheidend** (Grid-Umbau am schlanken Gerüst statt an
3305 Zeilen). Jede Extraktion ist **verhaltensneutral**, eigener Commit, lokal getestet.

### E2 — Einheitliches Grid-Layout (kein Overlay auf Desktop)

Die rechte Leiste wird eine **echte CSS-Grid-Spalte** — dieselbe Technik wie die linke App-Sidebar
(`.app-shell { grid-template-columns: var(--sidebar-width) 1fr }`). Damit schrumpft der Content
nativ; **kein** `padding-right`-Trick, **kein** `position: fixed`, **kein** z-index-Gefriemel gegen
die sticky Bars, und die Panel-Spalte scrollt natürlich unabhängig.

**Das eliminiert die „drei Modi"-Komplexität:** Es gibt nur noch **offen/zu** + **persistierter
Zustand**. „Overlay" (Desktop-schwebend) entfällt; „docked" ist der Normalzustand; „immer auf" =
persistierter offener Zustand.

**Verortung:** in einem **neuen `(app)/doc/[id]/+layout.svelte`** (Grid `[content | right-panel]`
innerhalb von `main-content`), **nicht** in der globalen App-Shell. Grund: SvelteKit-Child-Pages
können nicht ohne Portal in eine Parent-Grid-Spalte rendern, und eine globale rechte Spalte würde
alle (app)-Seiten berühren (Regressionsrisiko). Gleiche Technik wie links, lokal gekapselt.

### E3 — Mobile bleibt Drawer (kritisch geprüft)

Auf **<1024px** kann die Leiste keine Spalte sein (kein Platz bei 375px). Sie wird dort ein
**Drawer-Overlay mit Backdrop** — exakt das Pattern der linken Sidebar auf Mobile. Das ist **kein**
Widerspruch zu „Overlay weg" (das gilt dem Desktop-Schwebemodus), sondern Notwendigkeit und
konsistent. Die gespeicherte „offen"-Präferenz greift nur ≥1024px.

### E4 — KI wird der 5. Tab (eine rechte Leiste)

Das `AiPanel` (heute eigene fixed-Leiste rechts/bottom mit „mutual exclusion") wird ein **Tab** neben
Contents/History/Backlinks/Comments. Die mutual-exclusion-Logik entfällt → simpler Tab-Wechsel.
`Cmd/Ctrl+Shift+K` öffnet die Leiste und wechselt zum KI-Tab. Das **Inline-Bubble-AI-Popup**
(Selektion → KI) bleibt unberührt (separates System). Auf Mobile ist die KI ein Tab im Drawer
(Eingabe unten fixiert) — das Bottom-Sheet entfällt (User-Entscheidung: konsequent eine Leiste).

### E5 — Resize/Drawer-Mechanik wiederverwenden (DRY)

Die linke Sidebar hat Resize-Handle + localStorage + matchMedia-Drawer-Logik. Diese wird in ein
gemeinsames Util/Hook (`useResizablePanel` o. ä.) extrahiert und links **und** rechts genutzt.

---

## 2. Ist-Zustand (verdichtet, aus Analyse)

- **`doc/[id]/+page.svelte` — 3305 Z.** (Script 1–812 / Template 815–2072 / Style 2074–3305).
  Verantwortlichkeiten vermischt: Panel-State, AI-State, View-Mode, Save-Debounce, Revision-Diff,
  Required-Reading, Doc-Actions, Keyboard, Meta-Bar-UI, Editor-Lifecycle.
- **`DocSidePanel.svelte`** — `position: fixed; right:0`, `transform: translateX`, z-index 200,
  Resize (localStorage `doc-side-panel-width`), Backdrop nur <1024px. Tabs via Snippets.
- **`AiPanel.svelte` — 1677 Z.** — eigene fixed-Leiste (Desktop rechts 360px **hardcoded**, Mobile
  Bottom-Sheet `orimora.aiPanel.height`); mutual-exclusion mit `panelView` auf Desktop. Liest nur
  `editor.state.selection`/`getText()` → passt als Tab.
- **App-Shell** (`(app)/+layout.svelte`): `.app-shell` Grid `var(--sidebar-width) 1fr`
  (Transition auf grid-template-columns), `<main class="main-content">` = Scroll-Container.
  Linke Sidebar: Grid-Spalte (Desktop) / fixed Drawer + Backdrop (Mobile, `--z-sidebar: 350`).
- **z-index-Token-Skala** in `tokens.css` (`--z-*`). Ausreißer: `.doc-sticky-bar` `z-index: 4`
  hardcoded (sollte `var(--z-sticky)`), beim Anfassen korrigieren.
- **Breakpoints:** 1024 (Panel docked/Drawer), 768 (Sidebar docked/Drawer), 639/480 (Meta-Bar).
  Nur Media Queries, keine Container Queries.
- **Persistenz heute:** localStorage (`sidebar-width`, `doc-side-panel-width`,
  `orimora:doc-viewmode:{docId}`, `orimora.aiPanel.height`). User-Preferences (Server, JSON-Spalte
  `users.preferences` + Zod `preferencesPatchSchema` + `mergeUserPreferences`) existiert, wird für
  Panels noch nicht genutzt.

---

## 3. Phasenplan

> Konvention: jede Phase = mehrere atomare, verhaltensneutrale Commits; nach jeder Phase grüne Gates
> (oxlint, svelte-check, vitest, build) **und** lokaler Smoke-Test durch den User.

### Phase 0 — Sicherheitsnetz

- Bestandsaufnahme E2E/Tests der doc-page (vermutlich dünn).
- **Vorab Playwright-E2E** für die kritischen Flows, die der Refactor nicht brechen darf: Dokument
  öffnen, Read/Edit-Toggle, Panel öffnen je Tab, Kommentar-Flow, Revision-Diff anzeigen, KI-Panel
  öffnen, Mobile-Drawer. Dienen als Regressions-Netz für Phase 1–3.

### Phase 1 — Monolith zerlegen (verhaltensneutral)

Reihenfolge nach Risiko (niedrig → hoch), jeweils eigener Commit + Test:

1. **View-Mode** → `src/lib/stores/viewMode.svelte.ts` (localStorage-backed, SSR-safe). ~trivial.
2. **Keyboard + Utils** → Composable (`useDocumentKeyboard.svelte.ts`) + `formatUpdatedAt` in utils.
3. **Revision-Diff-Layer** → `<RevisionDiffLayer>` + State-/Fetch-Modul (`.svelte.ts`). ~480 Z raus,
   isoliert. **Vorsicht:** setzt heute `editorInstance = null` — Remount-Verhalten exakt erhalten.
4. **Required-Reading** → `<RequiredReadingManager>` (Banner + Modal + POST). ~240 Z, Admin-Silo.
5. **Save-Manager** → `useDocumentSave.svelte.ts` (Debounce title/content, `sendBeacon` on pagehide).
6. **Doc-Actions** → Util/Store (`apiPost` ggf. nach `#lib/utils/api.ts`; archive/duplicate/move).
7. **Panel-/AI-State** → `src/lib/stores/docPanel.svelte.ts` — **vereint `panelView` + `aiOpen` +
   künftigen `open`-State**; bereitet E4 vor (KI ist nur ein weiterer Tab-Wert).
8. **Meta-Bar** → `<DocMetaBar>` (Status/View/Emoji/Panels/Actions). ~885 Z (Template+Style),
   größter Gewinn, höchstes Prop-Risiko → zuletzt, mit klarem Props/Events-Interface.

**Ziel:** `+page.svelte` von 3305 → ~1200–1500 Z, jede Teilfunktion eigene Datei.

### Phase 2 — Grid-Layout, Overlay weg

1. **`(app)/doc/[id]/+layout.svelte`** anlegen: Grid `[content] 1fr [right-panel] var(--doc-panel-width)`
   (Desktop), Transition auf `grid-template-columns` (wie App-Shell). Spalte = 0 wenn zu.
2. **`useResizablePanel`**-Hook aus der linken Sidebar extrahieren; rechts wiederverwenden.
3. `DocSidePanel` von `fixed`/`transform` auf **Grid-Spalten-Kind** umstellen; eigener
   `overflow-y: auto`. `padding-right`-Trick + `--editor-fixed-inset-left`-Bezug entfernen.
4. **Mobile (<1024px):** Drawer-Pfad (fixed + Backdrop) wie linke Sidebar; Spalte kollabiert.
5. Sticky-Bars (Breadcrumb/Meta) auf die **Content-Spalte** beschränken; `.doc-sticky-bar`
   z-index → Token.
6. AI-Panel-`fixed`-Layout vorerst beibehalten (wird in P3 zum Tab) **oder** direkt in die Spalte
   ziehen — je nachdem, was in P3 sauberer ist.

### Phase 2.5 — AiPanel intern zerlegen (NEU — VOR P3; verhaltensneutral) — ✅ ERLEDIGT

Reihenfolge-Entscheidung (2026-06-20): **erst zerlegen, dann integrieren.** Der `AiPanel` ist
selbst ein 1677-Zeilen-Monolith — derselbe „kein Monolith"-Anspruch wie bei der doc-page gilt.
Die Zerlegung ist verhaltensneutral (Panel bleibt funktional identisch, leicht testbar), und P3
wird dadurch eine fokussierte Verhaltensänderung auf sauberer Basis statt am Monolithen.
Kritisch geprüft gegen „erst integrieren": Letzteres baut die Tab-Integration am Monolithen
(riskanter) und zerlegt danach im komplexeren Tab-Kontext — B (zerlegen zuerst) gewinnt.

**Umsetzung (Commits `3e770ab`, `cbd490d`):**

1. **Markdown-Dedup:** AiPanel hielt eigene Kopien der Markdown-Helfer — jetzt single source in
   `ai-insert.ts` (`markdownToSafeHtml`/`stripWrappingCodeBlock`/`looksLikeHtml`/
   `rewriteMermaidFences`, exportiert + getestet).
2. **Logik → Reactive-Class:** `ai-assistant.svelte.ts` (`AiAssistant`) kapselt den
   Request-Lifecycle (message/preview/panelState/contextMode, submit/cancel/discard,
   Insert-Varianten). Pure Entscheidungslogik (State-Transitionen, canSubmit, Context-Preview) in
   `ai-assistant.ts` — getestet (pure-`.ts` getestet, `.svelte.ts`-Glue nicht, da vitest ohne
   Svelte-Plugin läuft).
3. **SSE-Dedup:** die Class nutzt das bestehende `streamAiChat()` statt einer eigenen
   `parseSSEStream`-Kopie. `streamAiChat` behaviour-neutral erweitert (`onState('finalizing')` +
   `AiStreamError` mit Partial-Payload). Drei Aufrufer (AiPanel/slash/selection) teilen jetzt eine
   SSE-Quelle.
4. AiPanel: **1677 → 1340 Z.** (davon ~696 scoped CSS, ~250 Layout/Resize-Script, ~353 Template).
   Logik-Monolith beseitigt.

**Bewusste Abweichung vom ursprünglichen Schritt 2 („UI → Unter-Komponenten"):** Der reine
Template-Split (Kontext-Chips/Quick-Prompts/Preview/Input/Aktionen) wird **nicht** standalone
gemacht, sondern **in P3 mitgezogen**. Begründung: In P3 wird der Panel-_Inhalt_ in den KI-Tab
umgezogen und der Layout/Resize-Rumpf fällt weg; ein Split jetzt würde `ai` durch 5 Komponenten
verdrahten und in P3 erneut umverdrahten (Doppel-Churn). Das eigentliche Ziel von P2.5 — kein
Logik-Monolith mehr — ist erreicht; die Content-Subkomponenten entstehen in P3, wo sie echte
Komplexität reduzieren.

### Phase 3 — KI als 5. Tab (korrigiert)

1. AI als Tab-Wert `'ai'` im `docPanel`-Store; Mutual-Exclusion raus; `aiOpen`-Getter.
2. **Kein State-/Stream-Verlust (korrigiert):** der KI-Tab wird **gemountet gehalten** (CSS
   `display:none` wenn inaktiv), NICHT via `{#if}` — sonst bricht ein Tab-Wechsel laufendes
   Streaming ab und verwirft den Prompt (echter Regress). Die anderen Tabs bleiben `{#if}` (kein
   flüchtiger State; CommentPanel/RevisionList sollen nicht ungenutzt fetchen). Focus/Scroll an
   „wird sichtbar" knüpfen statt an Mount.
3. AiPanel: Layout/Resize/Drag-Handle/360px/Bottom-Sheet entfernen → füllt den Tab-Body; Breite
   kommt vom Grid (P2). `open`-Prop raus, `onClose` bleibt (Tab schließen nach Insert/Replace).
4. DocSidePanel 5. Tab „KI"; page Tab-Content; `Cmd/Ctrl+Shift+K` → KI-Tab toggeln; AI-Padding-Trick
   (`.doc-page.ai-panel-desktop-open`) entfernen.

### Phase 4 — Persistenz + Politur

1. **Persistenz schichten:** Modus/offen-Zustand + aktiver Tab in `user.preferences`
   (z. B. `docPanelOpen: boolean`, `docPanelTab: 'toc'|…|'ai'|null`) — geräteübergreifend, wie
   `theme`. **Breite bleibt localStorage** (gerätespezifisch). „Immer auf" = `docPanelOpen` true.
2. Responsive-Guard: persistierter offen-Zustand nur ≥1024px wirksam; <1024px Drawer geschlossen-default.
3. Escape/Backdrop nur im Drawer (Mobile); im docked-Desktop kein Backdrop, Content interaktiv.
4. a11y: Fokus-Management (Tab-Wechsel, Drawer-Trap nur mobil), ARIA, Touch-Targets ≥44px.
5. Tests + kritischer lokaler Durchlauf (375/768/1280).

### Phase 5 — Abschluss-Review (Qualität & Monolithen) — am Ende des Gesamt-Features

Nach P4 ein expliziter Review-Durchgang über **alle** im Feature berührten/entstandenen Dateien
(doc-page, DocSidePanel, AiPanel + `ai-*`-Module, docPanel-Store, neue Subkomponenten):

1. **Monolith-Check:** Zeilenzahl + Single-Responsibility je Datei; verbliebene Groß-Templates
   (AiPanel-Content → Subkomponenten aus P3?) und Groß-CSS prüfen.
2. **DRY/Separation:** keine wieder eingeschlichenen Duplikate (Markdown/SSE/Resize/Insert);
   Logik in pure `.ts` + getestet, Glue dünn.
3. **Sicherheit:** `{@html}`-Pfade (DOMPurify), SSRF/Outbound unverändert sicher, keine
   Secrets/PII im Log.
4. **Verhaltensneutralität bestätigen:** Diff gegen Feature-Start, keine ungewollten UX-Änderungen.
5. **Gates:** voller `yarn lint` (Architektur-Gates), svelte-check, Coverage-Schwellen, E2E der
   kritischen Doc-Flows.

> Vom User beauftragt (2026-06-20): „am Ende des gesamten Features alles nochmal auf Qualität,
> Monolithen etc. prüfen."

---

## 4. Aufwand & Reihenfolge-Risiko

| Phase                 | Aufwand (grob) | Risiko                               |
| --------------------- | -------------- | ------------------------------------ |
| P0 Netz               | ~0.5 Tag       | niedrig                              |
| P1 Refactor           | ~4–5 Tage      | niedrig je Schritt (Meta-Bar mittel) |
| P2 Grid               | ~2 Tage        | mittel (Editor-Remount, sticky Bars) |
| P3 KI-Tab             | ~1.5 Tage      | mittel (AI-Breite, Keyboard)         |
| P4 Persistenz/Politur | ~1 Tag         | niedrig                              |

**Gesamt: ~9–10 Tage**, phasenweise, lokal testbar.

---

## 5. Risiken & Wachpunkte

1. **Editor/Collab-Remount.** y-prosemirror reagiert empfindlich auf Remounts (Reconnect/Datenfluss).
   Beim Layout-Umbau (P2) Editor-Mount **stabil** halten; `editorMountKey`-Logik nicht versehentlich
   triggern. Nach P2 explizit Collab-Reconnect-Verhalten testen.
2. **Dünnes Test-Netz** → P0 baut es vor (Voraussetzung, nicht optional).
3. **Grid + sticky Bars** Zusammenspiel (Scroll-Kontext, top-Offsets) — Detailarbeit in P2.
4. **Persistenz-Streuung** (localStorage vs. preferences) bewusst geschichtet halten (4.1).
5. **Scope-Disziplin:** P1-Schritte strikt verhaltensneutral (keine „nebenbei"-UX-Änderung), sonst
   verschwimmt das Regressions-Netz.

---

## 6. Offene Detailpunkte (in der jeweiligen Phase zu entscheiden)

- Sollen Breadcrumb/Meta-Bar im docked-Desktop **nur** über der Content-Spalte stehen (empfohlen) oder
  über die volle Breite inkl. Panel? (P2)
- Default-Tab beim ersten Öffnen pro User? (P4 — `docPanelTab`)
- ~~AI-Panel interne Zerlegung (1677 Z.)~~ — ✅ erledigt in P2.5 (Logik in `AiAssistant`-Class +
  pure `ai-assistant.ts`; SSE/Markdown dedupliziert). Content-Subkomponenten folgen in P3.
