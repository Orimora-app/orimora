# Smoke-Test — Phase 3: Deprovisioning (Audit Round 3, Cluster 3)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 4 Cluster-3-Commits (`4c5561f`, `740401a`, `2b05c77`, + Erasure) — Token-suspendedAt-Check, Collab-WS-suspendedAt-Check, proaktiver Kill-Switch, vollständige Account-Löschung.
**Findings:** A3-H-4 (MCP/Token), A3-H-5 (Collab-WS), A3-M-13 (Kill-Switch), A3-H-7/H-17 (Erasure).
**Ziel:** Ein gesperrter/gefeuerter Nutzer verliert **sofort und überall** den Zugriff; ein gelöschter Account hinterlässt keine Credentials/PII.

> **Voraussetzung:** Ein Admin, der ein **zweites Mitglied** sperren/löschen kann (Member-Management). Für die Token-Tests braucht das Mitglied einen **API-Key** (Settings → Developers).

---

## A. A3-H-4 / A3-M-13 — Sperrung stoppt Token + Sessions sofort

| #   | Schritt                                                                                    | Erwartet                                               | OK? |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ | --- |
| A1  | Mitglied `bob` legt einen **API-Key** an und ruft damit z. B. `GET /api/v1/documents` auf. | Funktioniert (200).                                    | ☐   |
| A2  | Admin **sperrt** `bob` (suspend).                                                          | —                                                      | ☐   |
| A3  | Erneut `GET /api/v1/documents` mit Bobs Key.                                               | **401/abgelehnt** (Key sofort ungültig).               | ☐   |
| A4  | Bobs **aktive Browser-Session**: nächste Aktion / Reload.                                  | Ausgeloggt / kein Zugriff (Session proaktiv entfernt). | ☐   |
| A5  | _(falls MCP eingerichtet)_ Bobs MCP-Client (`kb_`/`mcp_`) macht einen Read.                | **Abgelehnt.**                                         | ☐   |

---

## B. A3-H-5 — Collab-WebSocket verweigert gesperrten Nutzer

| #   | Schritt                                                                     | Erwartet                                                                                                    | OK? |
| --- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --- |
| B1  | Bob (gesperrt aus A) öffnet ein Dokument zum Bearbeiten (neuer Editor-Tab). | Kein Editier-Zugriff — Collab-Socket wird abgelehnt (Doc lädt nicht als editierbar / Verbindung scheitert). | ☐   |

> Hinweis: Ein **bereits offener** Editor-Tab von vor der Sperrung bleibt evtl. bis zum Reload/Disconnect verbunden — die Terminierung _laufender_ Sockets ist ein bewusst dokumentiertes Folge-Item (A3-M-12). Neue Sockets werden abgelehnt.

---

## C. A3-M-13 — Entsperren stellt Zugriff wieder her (Nicht-Regression)

| #   | Schritt                        | Erwartet                                                                                                  | OK? |
| --- | ------------------------------ | --------------------------------------------------------------------------------------------------------- | --- |
| C1  | Admin **entsperrt** `bob`.     | —                                                                                                         | ☐   |
| C2  | Bob meldet sich neu an.        | Funktioniert.                                                                                             | ☐   |
| C3  | Bobs **alter** API-Key aus A1. | **Bleibt ungültig** (wurde bei Sperrung revoziert — Bob muss einen neuen Key erstellen). Das ist gewollt. | ☐   |

---

## D. A3-H-7/H-17 — Account-Löschung erased vollständig

| #   | Schritt                                                                                                                | Erwartet                                                                                                                    | OK? |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --- |
| D1  | Bob (oder ein Test-Account) durchläuft den **Account-Löschen**-Flow (Settings → Account → Löschen → Bestätigungslink). | Account gelöscht/anonymisiert.                                                                                              | ☐   |
| D2  | Login-Versuch mit der alten E-Mail.                                                                                    | Nicht möglich.                                                                                                              | ☐   |
| D3  | Bobs alter API-Key.                                                                                                    | Ungültig.                                                                                                                   | ☐   |
| D4  | _(DB-Spot-Check, falls Zugriff)_ `users`-Zeile + MFA/Passkey/Web-Push-Tabellen für die userId.                         | users-Zeile anonymisiert, PII-Spalten (externalId/avatarUrl/pendingEmail) **NULL**; MFA/Passkey/Web-Push-Rows **gelöscht**. | ☐   |

---

## Hinweise

- **A3-H-5 (Collab-WS)** und **A3-H-1-Klasse (SSO)** haben keine automatisierten Handler-Flow-Tests (Closures ohne isolierten Harness); die Logik ist mechanisch + svelte-check-geprüft, daher sind die manuellen Checks hier wichtig.
- **A3-M-12 (laufende Sockets killen)** ist ein dokumentiertes Folge-Item (braucht ein Per-User-Connection-Registry). Aktuell: neue Sockets abgelehnt + Sessions/Tokens proaktiv revoziert.

---

## Ergebnis

- [ ] **A (Token/Session-Sperre)** bestanden
- [ ] **B (Collab-WS-Sperre)** bestanden
- [ ] **C (Entsperren)** bestanden
- [ ] **D (Löschung/Erasure)** bestanden

→ Alle anwendbaren grün = **Cluster 3 live bestätigt.**
