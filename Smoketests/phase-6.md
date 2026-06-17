# Smoke-Test — Phase 6: MCP-Write-Pfad-Vereinheitlichung + E2E-Smoke-Gate (Audit Round 3, Cluster 6 & 7)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 2 Commits (`3e165e6` Cluster 6, `fd9ee60` Cluster 7).
**Findings:** A3-H-20 (Backlink-Index über alle Write-Flächen), A3-H-21 (MCP-Writes emittieren kanonische Events), A3-H-24 (E2E-Smoke-Gate in CI reaktiviert).

> **Voraussetzung:** Ein MCP-fähiger Client (Obsidian-Plugin oder API-Key mit `write`-Scope) + ein konfigurierter Webhook (für die Event-Prüfung) und/oder Publishing-Channel. Inbox-Collection für die Brain-Tools gesetzt (Settings → Developers → MCP).

---

## A. A3-H-20 — Backlinks werden über JEDE Write-Fläche gepflegt

| #   | Schritt                                                                                                                             | Erwartet                                                         | OK? |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --- |
| A1  | Per **MCP** ein Dokument **anlegen**, dessen Inhalt einen Link auf ein bestehendes Dokument enthält (`/doc/<id>` oder `@`-Mention). | Im Ziel-Dokument erscheint der neue Backlink im Backlinks-Panel. | ☐   |
| A2  | Per **MCP** ein bestehendes Dokument **editieren/anhängen** (append/prepend/update) mit einem neuen Doc-Link.                       | Backlink im Ziel erscheint; ein entfernter Link verschwindet.    | ☐   |
| A3  | Ein Dokument mit Links **kopieren** (UI oder MCP `copy_document`).                                                                  | Die Kopie taucht ebenfalls als Backlink im verlinkten Ziel auf.  | ☐   |
| A4  | _(Nicht-Regression)_ In der **UI** ein Dokument anlegen/editieren mit Link.                                                         | Backlink wie bisher vorhanden (kein Doppel-Eintrag).             | ☐   |

## B. A3-H-21 — MCP-Writes feuern Webhooks / Publishing

| #   | Schritt                                                                                                           | Erwartet                                                                 | OK? |
| --- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --- |
| B1  | Webhook auf `document.created` + `document.updated` abonnieren. Per **MCP** ein Dokument **anlegen** (mit Titel). | `document.created`-Webhook wird zugestellt (vorher: gar keiner für MCP). | ☐   |
| B2  | Per **MCP** ein Dokument **editieren** (update/append/prepend/insert).                                            | `document.updated`-Webhook wird zugestellt (debounced ~5 min).           | ☐   |
| B3  | Per **MCP** `quick_capture` (Modus `new`) bzw. `journal_append` (neuer Tag).                                      | `document.created`-Webhook für die neue Inbox-/Journal-Notiz.            | ☐   |
| B4  | Einen **Publishing-Channel** im Scope der MCP-Ziel-Collection konfigurieren, dann per MCP ein Dokument anlegen.   | Channel-Re-Sync wird ausgelöst (über `document.created`).                | ☐   |
| B5  | _(Nicht-Regression)_ Dieselben Aktionen in der **UI**.                                                            | Webhooks/Publishing wie bisher — keine Doppel-Zustellung.                | ☐   |

## C. A3-H-24 — E2E-Smoke-Gate in CI (kein manueller App-Test)

| #   | Schritt                                                         | Erwartet                                                                              | OK? |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --- |
| C1  | Einen **PR** öffnen (oder auf `main` pushen).                   | Job **„E2E Smoke (Playwright)"** läuft (nicht mehr `if: false`) und ist **grün**.     | ☐   |
| C2  | CI-Log prüfen: nur die `@smoke`-Tests laufen.                   | Nur `auth.spec.ts` (Login, Auth-Boundary 401, Magic-Link single-use, Session/Logout). | ☐   |
| C3  | Lokal optional: `yarn test:e2e:smoke` (dev-Server muss laufen). | Smoke-Set grün; Feature-Specs werden **nicht** ausgeführt.                            | ☐   |

---

## Hinweise

- **Webhook-/Event-Timing:** `document.updated` ist **debounced** (~5 min Idle-Fenster pro Webhook+Dokument). `document.created` ist sofort. Bei B2 also etwas Geduld bzw. Worker-Debounce beachten.
- **Publishing bei Edit:** Der Publishing-Channel-Subscriber überspringt das debounced-Update bewusst (synct auf `document.created` / Publish-Übergänge) — identisch zum internen App-Schreibpfad. Re-Sync bei reinen MCP-Edits ist daher kein Bug, sondern bestehende Logik.
- **E2E-Smoke wächst inkrementell:** weitere stabile Specs (restricted-collection read denial, share) werden später mit stabilen `data-testid` gehärtet und per `{ tag: '@smoke' }` ins Gate aufgenommen (siehe `internal/backlog.md` → „E2E hardening").

---

## Ergebnis

- [ ] **A (Backlinks überall)** · [ ] **B (MCP-Events/Webhooks)** · [ ] **C (E2E-Smoke-Gate grün)**

→ Alle anwendbaren grün = **Cluster 6 & 7 live bestätigt.**
