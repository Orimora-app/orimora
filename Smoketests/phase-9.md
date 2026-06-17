# Smoke-Test — Phase 9: LOW- & INFORMATIONAL-Findings (Audit Round 3, Cluster L-A … L-F)

**Datum angelegt:** 2026-06-10
**Deckt ab:** alle 19 LOWs + 3 INFORMATIONAL (Commits `f6fe32e`, `189ecca`, `0ad084b`, `7250361`, `d2361e5`, `dbe786a`).
**Findings:** A3-L-1 … A3-L-19, A3-I-1 … A3-I-3.

> Viele LOWs/INFORMATIONAL sind interne Korrektheit (Atomarität, Schema-Härtung,
> Logging-Redaktion, Replay-Signaturen) und durch Unit-/Integrationstests abgedeckt —
> diese Liste enthält nur die **manuell verifizierbaren**. Der Rest steht unter „Rein intern".

---

## A. SSO-MFA-Signal (A3-L-1)

| #   | Schritt                                                                                                                                 | Erwartet                                                                                         | OK? |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --- |
| A1  | Team auf **enforce-MFA**. Über einen IdP einloggen, der **kein** MFA-Signal sendet (kein `amr: ['mfa']`, kein MFA-AuthnContext).        | Session als `sso_no_mfa` → Nutzer landet auf der **Pflicht-Enrollment**-Seite (Faktor verlangt). | ☐   |
| A2  | Denselben Login mit einem IdP, der **MFA asserted** (`amr` enthält `mfa`/zweiten Faktor, bzw. MFA-`AuthnContextClassRef`, z. B. Azure). | Session als `sso` → **kein** Enrollment-Zwang, Login normal durchgereicht.                       | ☐   |
| A3  | _(Nicht-Regression)_ Team **ohne** enforce-MFA, IdP ohne MFA-Signal.                                                                    | Login wie bisher, kein Enrollment-Zwang.                                                         | ☐   |

## B. Email-Change-Härtung (A3-L-2, A3-L-9)

| #   | Schritt                                                                                                  | Erwartet                                                                           | OK? |
| --- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --- |
| B1  | Email-Change anstoßen, Bestätigungslink **zweimal** aufrufen.                                            | Erster Aufruf bestätigt, **zweiter wird abgelehnt** (atomarer Single-Use). _(L-2)_ | ☐   |
| B2  | In einem Team mit gesetzten `allowedDomains`: Email-Change auf eine **nicht erlaubte** Domain anfordern. | **Abgelehnt** — Domain-Enforcement greift auch beim Self-Service. _(L-9)_          | ☐   |
| B3  | _(Nicht-Regression)_ Email-Change auf eine **erlaubte** Domain.                                          | Funktioniert wie bisher.                                                           | ☐   |

## C. Step-up-Gating sensibler Aktionen (A3-L-3, A3-L-4)

| #   | Schritt                                                                                    | Erwartet                                                         | OK? |
| --- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | --- |
| C1  | Mit länger bestehender Session die **erste TOTP-Einrichtung** starten (`mfa.enrollStart`). | **Step-up verlangt** vor dem Binden des Faktors. _(L-3)_         | ☐   |
| C2  | Den **GDPR-PII-Export** (`users.export`) anstoßen.                                         | **Step-up verlangt**, bevor das PII-Archiv erzeugt wird. _(L-4)_ | ☐   |

## D. SCIM-Off-boarding & ETag (A3-L-5, A3-L-6)

| #   | Schritt                                                                             | Erwartet                                                                                | OK? |
| --- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --- |
| D1  | SCIM-Token als Admin erstellen → in der Token-Liste den **Ersteller** prüfen.       | `createdBy` ist gesetzt; Off-board-Rotation ist dokumentiert. _(L-5)_                   | ☐   |
| D2  | SCIM-Gruppen-Mitgliederliste ändern, dann mit altem `If-Match`-ETag erneut PATCHen. | ETag hat sich geändert (`updatedAt` gebumpt) → veralteter Request wird erkannt. _(L-6)_ | ☐   |

## E. Existence-Oracle & Tenant-Scoping (A3-L-10, A3-L-11)

| #   | Schritt                                                                                            | Erwartet                                                                               | OK? |
| --- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --- |
| E1  | Ein Dokument in einer **restricted Collection** ohne Leserecht **pinnen/sternen** versuchen.       | **Kein Oracle** — gleiche Antwort wie für nicht-existent (kein Existenzleck). _(L-10)_ | ☐   |
| E2  | Als Admin `storage.quota setUserSoftLimit`/`resetNotice` auf einen Nutzer eines **anderen Teams**. | **Abgelehnt** — Aktion ist team-scoped, kein Cross-Tenant. _(L-11)_                    | ☐   |

## F. MCP-AccessMap-Invalidierung (A3-L-12)

| #   | Schritt                                                                                             | Erwartet                                                                                       | OK? |
| --- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --- |
| F1  | Über MCP auf Dokumente zugreifen, dann einem Nutzer eine Berechtigung **entziehen**; sofort erneut. | Zugriff spiegelt die Änderung zeitnah (Cache wird bei Permission-Change invalidiert). _(L-12)_ | ☐   |

## G. Git-Mirror-Orphan-Sweep (A3-L-15)

| #   | Schritt                                                                                                  | Erwartet                                                                                               | OK? |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --- |
| G1  | Einen verwaisten Git-Mirror-Temp-Ordner simulieren (Worker-Kill mitten im Publish), App **neu starten**. | Orphan-Dir wird beim **Worker-Start** gesweept — PAT in `.git/config` liegt nicht ~24h herum. _(L-15)_ | ☐   |

## H. GDPR-Export-Vollständigkeit (A3-L-17)

| #   | Schritt                                             | Erwartet                                                                                                                                                       | OK? |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| H1  | GDPR-Self-Service-Export ziehen und das ZIP öffnen. | Enthält `web_push_subscriptions.json`, `mfa.json`, `passkeys.json`, `notifications.json` + `externalId` im Profil — **nur Metadaten, keine Secrets**. _(L-17)_ | ☐   |

## I. Logging-Redaktion (A3-L-18)

| #   | Schritt                                                                | Erwartet                                                                             | OK? |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --- |
| I1  | Über die Auth-Pfade einloggen/fehlschlagen, dann die App-Logs ansehen. | **Keine Roh-Client-IP** im nicht-redigierenden Logger — nur Pseudonym/Hash. _(L-18)_ | ☐   |

## J. Queue-Backlog-Alert (A3-L-19)

| #   | Schritt                                                                                | Erwartet                                                                | OK? |
| --- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --- |
| J1  | `GET /api/admin/queue.health` (Cap `settings.backup`) im Normalbetrieb aufrufen.       | Pro Queue `waiting/active/failed/delayed`, `healthy: true`.             | ☐   |
| J2  | Eine Queue künstlich über die Pending-Schwelle (Default 5000) füllen, erneut abfragen. | Diese Queue meldet `healthy: false` → Alert kann daran hängen. _(L-19)_ | ☐   |

## K. INFORMATIONAL (A3-I-1/2/3)

| #   | Schritt                                                                                                                                               | Erwartet                                                                                                                 | OK? |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --- |
| K1  | Als Team-Member **ohne** expliziten ACL-Grant ein Dokument in einer **unrestricted** Collection öffnen und die Kommentare ansehen.                    | Kommentare sind **sichtbar** (vorher fälschlich verborgen). Restricted-Collection ohne Grant: weiter NOT*FOUND. *(I-1)\_ | ☐   |
| K2  | _(Operator)_ Audit-File-Sink: `filePath` durch einen **Symlink** ersetzen, Export laufen lassen; sonst Permissions der frisch erzeugten Datei prüfen. | Export **verweigert** den Symlink (ELOOP); neue Trail-Datei ist `0o600` (owner-only). _(I-2)_                            | ☐   |
| K3  | _(Doku)_ DPA-Vorlage §9 prüfen.                                                                                                                       | Enthält die **Limitation** zu extern exportierten SIEM-Audit-Daten (EN + DE). _(I-3)_                                    | ☐   |

---

## Rein intern / per Test abgedeckt (kein manueller Smoke)

- **A3-L-7** (SAML-RelayState-Kommentar korrigiert) · **A3-L-8** (`wantAssertionsSigned !== false` am Schema erzwungen) — Schema-/Doku-Härtung.
- **A3-L-13** (Audit-Export-HMAC signiert jetzt `${timestamp}.${body}`, `t=,v=`) · **A3-L-14** (SIEM-Advisory-Lock: reservierte Connection wird bei Unlock-Fehler zerstört) — Integration/Unit.
- **A3-L-16** (AI-Image-Download mit Größen-Cap auf `arrayBuffer`) — Integration.
- **A3-L-1**-Helfer (`mfa-signal.ts`) sind zusätzlich per Unit-Test abgedeckt (`mfa-signal.test.ts`, 16 Fälle).

## Offen

- Keine. Alle 19 LOWs **und** die 3 INFORMATIONAL (A3-I-1/2/3) sind umgesetzt. Damit
  ist — nach HIGH und MEDIUM — **jede Klasse von Audit Round 3 geschlossen**.

---

## Ergebnis

- [ ] **A (SSO-MFA)** · [ ] **B (Email-Change)** · [ ] **C (Step-up)** · [ ] **D (SCIM)** · [ ] **E (Oracle/Tenant)** · [ ] **F (MCP-Cache)** · [ ] **G (Git-Mirror-Sweep)** · [ ] **H (Export-Vollständigkeit)** · [ ] **I (IP-Logging)** · [ ] **J (Queue-Backlog)** · [ ] **K (Informational)**

→ Alle anwendbaren grün = **LOW + INFORMATIONAL live bestätigt** → Audit Round 3 vollständig remediert.
