# Abschluss-Review (P5): Doc-Panels vereinheitlichen + Grid + AiPanel-Refactor

- **Datum:** 2026-06-20
- **Branch:** `dev`
- **Bezug:** Abschluss von `audit/2026-06-20-doc-panels-unify-grid-refactor.md` (P1–P4)
- **Auftrag:** Vom User: „am Ende des gesamten Features alles nochmal auf Qualität,
  Monolithen etc. prüfen."

## Methode

Drei unabhängige Review-Agenten (frische Perspektive, da der Code in dieser Session selbst
geschrieben wurde) über die drei Bereiche, plus volle Gates:

1. **AI-Modul** — `ai-insert.ts`, `ai-assistant.ts`, `ai-assistant.svelte.ts`, `AiPanel.svelte`,
   `slash-ai.ts`, `selection-ai.ts` (DRY, SRP, State-Machine-Korrektheit, XSS, Reaktivität).
2. **Panel/Persistenz** — `docPanel.ts/.svelte.ts`, `DocSidePanel.svelte`, `resizablePanel.*`,
   `DocMetaBar.svelte`, Page-Verdrahtung (Hydration/Persist-Race, a11y, Responsive).
3. **Behaviour-/i18n-/Security-Sweep** — tote Keys, `console.*`, PII im Log, Dead-Code, SSRF,
   Architektur-Gates.

**Gesamturteil: kein HIGH-Severity-Befund.** Der Refactor ist sauber — Logik in getesteten
pure `.ts` + dünner Runes-Glue, SSE/Markdown dedupliziert (eine Quelle, drei Aufrufer),
`{@html}` durchgängig DOMPurify-sanitisiert, keine DB-Writes in Routes, keine Secrets/PII im Log.

## Behoben in diesem Durchgang

| ID   | Severity | Befund                                                                                                  | Fix                                                                       |
| ---- | -------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| P5-1 | LOW      | Tote i18n-Keys `ai_close`, `ai_resize_panel` (Panel hat keinen eigenen Close-Button/Resize-Handle mehr) | Aus `en.json`+`de.json` entfernt                                          |
| P5-2 | MEDIUM   | `.panel-tab` `min-height: 36px` < 44px (WCAG 2.5.5 / CLAUDE.md Touch-Target)                            | → `44px`                                                                  |
| P5-3 | MEDIUM   | `role="tablist"` ohne `aria-label` (5 Tabs ohne Gruppen-Name)                                           | `aria-label` + neuer Key `ui_doc_panel_tabs_aria` (EN/DE)                 |
| P5-4 | LOW      | Redundante `aiPanelOpen`-Prop an `DocMetaBar` (aus `panelView` ableitbar)                               | Prop entfernt, intern `$derived(panelView === 'ai')`; Page-Alias entfernt |
| P5-5 | LOW      | Veraltete Kommentare („mutual-exclusion", „AI open") nach Tab-Umbau                                     | Aktualisiert                                                              |
| P5-6 | LOW      | `streamAiChat`-SSE-Loop (jetzt geteilte Quelle) ungetestet                                              | 8 Unit-Tests (delta/done/finalizing/cancelled/error+partial/!ok)          |

## Aufarbeitung N1–N7 (2026-06-21)

- **N1 — ✅ behoben:** Server (`api/ai.chat`) sendet bei leerem Output jetzt `done` mit leerem
  `markdown` statt `error` → Client zeigt den lokalisierten Empty-State (`m.ai_empty_response`).
- **N2 — ✅ behoben:** `previewHtml` rendert jetzt aus einer **gedrosselten** `renderedPreview`
  (neue `throttle`-Util, leading+trailing+flush/cancel, getestet). Statt markdown-it+DOMPurify
  pro Delta läuft der Render gedeckelt (~11fps) und wird beim Stream-Ende sofort geflusht —
  bounded statt O(n²), Live-Vorschau bleibt erhalten. (debounce wäre falsch: würde während
  kontinuierlichem Streaming gar nicht rendern.)
- **N3 — ✅ behoben:** Volle Shell extrahiert (`createInlinePopup` in `inline-popup-dom.ts`):
  Header, Status-Row, `close`/`setStatus`, Escape/Outside-Click + deferred Listener-Attach +
  Abort-on-close. slash-ai/selection-ai liefern nur noch Positionierung, Body und `submit`;
  die Markup-Reihenfolge bleibt erhalten (Caller appended die Bausteine selbst). ~40 Z./Datei
  Dedup. Imperatives DOM → bitte beide Popups im Prod-Smoke kurz antesten.
- **N4 — ✅ behoben:** `markdownToContentNode` rewrited jetzt Mermaid-Fences → alle Insert-Pfade
  (Panel/slash/selection) konsistent live; `buildContentNode` delegiert.
- **N5 — ✅ behoben:** `debounce` hat `flush()`/`cancel()`; die Page flusht den Tab-Persist beim
  Unmount (kein Verlust bei SPA-Nav <500 ms).
- **N6 — ✅ behoben:** `ResizablePanel.dispose()` löst einen laufenden Drag (Listener + Body-
  Styles) beim Unmount; Page ruft es im onMount-Cleanup.
- **N7 — ✔ akzeptiert:** Pfeiltasten-Auto-Aktivierung der Tabs ist gültiges WAI-ARIA-Pattern.

**Alle N1–N7 abgeschlossen** (N7 bewusst akzeptiert). Aus dem P5-Review bleibt nichts offen.

## Bewusst dokumentiert (pre-existing oder out-of-scope — kein Fix jetzt)

Diese sind **nicht** durch dieses Feature entstanden bzw. würden die Verhaltensneutralität
verlassen; als separate Tickets sinnvoll:

- **P5-N1 (MEDIUM, pre-existing):** Leere Modell-Antwort kommt vom Server als `error`-Event
  (nicht `done`) → Client zeigt die rohe (englische) Provider-Fehlermeldung statt der
  lokalisierten `ai_empty_response`-Box; deren `done && !hasInsertableContent`-Zweig ist damit
  unerreichbar. Sauber wäre: Server sendet `done` mit leerem `markdown` für den Leer-Fall.
  Braucht Server-Koordination → eigenes Ticket.
- **P5-N2 (LOW, pre-existing):** `previewHtml` re-sanitisiert (markdown-it + DOMPurify) bei
  **jedem** Stream-Delta → O(n²) bei langen Antworten. Throttle/rAF während `streaming` wäre
  eine reine Performance-Optimierung (erst messen).
- **P5-N3 (LOW, pre-existing):** `slash-ai.ts` und `selection-ai.ts` teilen ~80 Zeilen
  Popup-Shell (Element-Factory, close/setStatus/setBusy, Escape/Outside-Click). Kandidat für
  ein `createInlineAiPopup()`-Helper.
- **P5-N4 (LOW):** Mermaid-Fences werden nur im Panel-Pfad (`buildContentNode`) zu Live-Nodes,
  nicht via slash/selection (`markdownToContentNode`). Optionaler `rewriteMermaid?`-Param würde
  das vereinheitlichen. (Verhalten unverändert ggü. vor dem Refactor.)
- **P5-N5 (LOW):** Der Tab-Persist-Debounce (500 ms) wird bei SPA-Navigation nicht geflusht —
  eine Tab-Änderung <500 ms vor Navigation kann verloren gehen (UI-Präferenz, re-persistiert
  beim nächsten Wechsel). `debounce` müsste `flush`/`cancel` exponieren.
- **P5-N6 (LOW, pre-existing aus P2.1):** `ResizablePanel.start` entfernt Window-Listener nur
  in `pointerup` — bei Unmount **während** eines aktiven Drags leaken sie. Sehr seltener Fall.
- **P5-N7 (INFO, akzeptiert):** Pfeiltasten-Roving aktiviert Tabs automatisch (gültiges
  WAI-ARIA „automatic activation"-Pattern); beim KI-Tab löst das Fokus/`syncContextMode` aus.
  Konsistent mit dem bisherigen Verhalten der anderen Tabs → akzeptiert.

## Gates

- `yarn vitest` (Editor + Stores): 63 grün (inkl. 8 neue streamAiChat-, 6 docPanel-Tests).
- Volle Suite zuvor: 1674 grün.
- `oxlint`: 0 Warnungen/Fehler. `svelte-check --threshold error`: 0 Errors.
- `vite build`: erfolgreich.

## Datei-Größen (Monolith-Check)

- `AiPanel.svelte`: **1677 → 960 Z.** (Logik in `AiAssistant`-Class + pure `ai-assistant.ts`;
  Layout fiel mit dem Tab-Umbau weg).
- `doc/[id]/+page.svelte`: **3305 → ~1.6k Z.** (P1-Zerlegung in Stores/Komponenten).
- Neue Module klein + fokussiert: `ai-assistant.ts` (pure, getestet), `ai-assistant.svelte.ts`
  (Glue), `docPanel.ts` (pure, getestet), `docPanel.svelte.ts` (Glue).

### Offenes Ticket — Datei-Zusammensetzung genauer untersuchen

Die Logik-Trennung ist erreicht, aber zwei Dateien sind noch groß (kohärent, aber prüfenswert):
`doc/[id]/+page.svelte` (1716 Z.: 491 Script / 597 Template / 628 scoped CSS) und
`DocMetaBar.svelte` (1123 Z.), sowie `AiPanel.svelte` (960 Z., davon 541 scoped CSS).
**TODO:** Zusammensetzung jeder dieser Dateien Zeile-für-Zeile aufschlüsseln (Template- vs.
CSS- vs. Script-Anteile, welche Blöcke sich als Subkomponente/co-located CSS auslagern lassen)
und entscheiden, was sich an Auslagerung wirklich lohnt vs. kohärent bleibt. Kandidaten:
AiPanel-Content-Subkomponenten (Preview/Chips/Input/Actions), Page-Tab-Buttons als Schleife,
große scoped-CSS-Blöcke. Eigene Analyse, bevor weiter zerlegt wird.
