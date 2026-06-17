# Smoke-Test — Phase 5: Egress & SSRF härten (Audit Round 3, Cluster 5)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 3 Cluster-5-Commits (`2be0b84`, `1071694`, `c1080ba`).
**Findings:** A3-H-16 (E-Mail-Payload-Verschlüsselung), A3-M-25 (Webhook-Secret aus Redis), A3-H-18 (Backup-Egress fail-closed), A3-M-27 (Offsite-SSRF + System-Admin-Gate), A3-M-29 (rclone-Error-Scrub), A3-M-24 (Git-Mirror-SSRF), A3-M-28 (OIDC token_endpoint/issuer-SSRF).

> **Voraussetzung:** System-Admin-Zugang. Redis-CLI hilfreich (aber optional) zum Prüfen, dass keine Klartext-Secrets in Jobs liegen. Für die Backup-Tests: Admin-Backups-Settings (`/settings/admin/backups`).

---

## A. A3-H-16 — E-Mail-Job-Payloads verschlüsselt in Redis

| #   | Schritt                                                                                                                      | Erwartet                                                                             | OK? |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --- |
| A1  | Eine E-Mail auslösen (z. B. **Magic-Link-Login** oder **E-Mail-Änderung**). Die E-Mail muss **ankommen** (Mailpit/Postfach). | E-Mail kommt an, Link funktioniert — Worker entschlüsselt korrekt.                   | ☐   |
| A2  | _(optional, Redis)_ Während der Job in der `email`-Queue liegt: Job-Daten inspizieren.                                       | Nur ein `enc`-Feld (Hex `iv:tag:ct`). **Kein** Klartext-`to`/`subject`/`html`/Token. | ☐   |

## B. A3-M-25 — Webhook-Signing-Secret nicht mehr im Redis-Payload

| #   | Schritt                                                                                          | Erwartet                                                                               | OK? |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --- |
| B1  | Einen **Webhook** anlegen (mit Secret). Ein Event auslösen (z. B. Dokument anlegen/publizieren). | Webhook wird zugestellt, `X-Orimora-Signature` ist **gültig** (Empfänger verifiziert). | ☐   |
| B2  | _(optional, Redis)_ Job in der `webhook`-Queue inspizieren.                                      | Felder `webhookId/url/teamId/payload` — **kein** `secret`.                             | ☐   |
| B3  | Ein Dokument **mehrfach schnell editieren** (debounced `document.updated`), dann ~5 min warten.  | Genau **eine** Zustellung, Signatur gültig.                                            | ☐   |
| B4  | Webhook **löschen**, bevor ein debounced-Job feuert.                                             | Keine Zustellung, **kein** Crash (Worker überspringt, Secret = null).                  | ☐   |

## C. A3-H-18 — Backup-Egress fail-closed (kein Klartext-PII off-host)

| #   | Schritt                                                                                                              | Erwartet                                                                                                                               | OK? |
| --- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --- |
| C1  | Off-site-Ziel konfigurieren, aber **keinen** Backup-Encryption-Key (age) setzen. Backup auslösen (`backup.trigger`). | Egress wird **blockiert**; Off-site-Status zeigt **failed**; **nichts** verlässt den Host. Log: „Backup egress BLOCKED … fail-closed". | ☐   |
| C2  | Backup-Encryption-Key (age) einrichten, Backup erneut auslösen.                                                      | Egress läuft, die Off-site-Datei ist **`.age`-verschlüsselt** (nicht im Klartext lesbar).                                              | ☐   |
| C3  | _(Nicht-Regression)_ Lokale Backup-Datei prüfen.                                                                     | Lokal bleibt **Klartext** (Egress-only-Verschlüsselung), Rotation unverändert.                                                         | ☐   |

## D. A3-M-27 — Offsite-Ziel: SSRF-Guard + System-Admin-Gate

| #   | Schritt                                                                                                                             | Erwartet                                                 | OK? |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --- |
| D1  | Als **Nicht-System-Admin** (aber mit `settings.backup`) versuchen, ein Off-site-Ziel zu speichern oder zu **testen**.               | **Abgelehnt** (403 — System-Admin erforderlich).         | ☐   |
| D2  | Als System-Admin ein SFTP/WebDAV-Ziel mit **interner/privater Host-Adresse** speichern (z. B. `https://10.0.0.5/dav`, `192.168.x`). | **Abgelehnt** (400 — „Destination host is not allowed"). | ☐   |
| D3  | Als System-Admin ein **legitimes öffentliches** Ziel (B2/öffentlicher SFTP) speichern + „Verbindung testen".                        | Akzeptiert; Test läuft.                                  | ☐   |

## E. A3-M-29 — rclone-Fehler ohne Secrets im Log

| #   | Schritt                                                                                                            | Erwartet                                                                                          | OK? |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | --- |
| E1  | Ein Off-site-Ziel mit **falschem Passwort/Host** konfigurieren, Egress/Test auslösen, dann **Server-Logs** prüfen. | Fehlermeldung sichtbar, aber **keine** Credentials/Passwörter/URL-Userinfo (redigiert mit `***`). | ☐   |

## F. A3-M-24 — Git-Mirror-Ziel: Allow-List + private-IP-Rejection

| #   | Schritt                                                                                                                | Erwartet                                                | OK? |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --- |
| F1  | Einen **Git-Mirror-Channel** mit einem Host **außerhalb** der Allow-List anlegen (z. B. `https://evil.example.com/r`). | **Abgelehnt** (DISALLOWED_HOST) — schon beim Speichern. | ☐   |
| F2  | Einen Git-Mirror mit einem **öffentlichen** allow-listed Host (z. B. `https://github.com/org/repo`) anlegen.           | Akzeptiert; Sync funktioniert.                          | ☐   |
| F3  | _(falls self-hosted)_ Einen über `GIT_MIRROR_ALLOWED_HOSTS` erlaubten internen Git-Host nutzen.                        | Akzeptiert (Operator-Opt-in für privates Netz).         | ☐   |

## G. A3-M-28 — OIDC: token_endpoint + issuer SSRF-validiert

| #   | Schritt                                                                                                                                | Erwartet                                                             | OK? |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --- |
| G1  | Einen **OIDC-Identity-Provider** mit Issuer auf privater/interner Adresse (`https://10.0.0.5`, `http://…`, mit Credentials) speichern. | **Abgelehnt** (IdentityProviderError — „issuer URL is not allowed"). | ☐   |
| G2  | Einen OIDC-Provider mit **legitimem öffentlichem** Issuer speichern und einen **Login** durchführen.                                   | Login funktioniert (Discovery + Token-Exchange laufen).              | ☐   |
| G3  | _(Defense-in-depth, schwer per UI)_ token_endpoint wird vor dem arctic-Exchange re-validiert.                                          | Nur via Code/Logs prüfbar.                                           | ☐   |

---

## Nicht (einfach) per UI testbar

- **A3-M-25 / A3-H-16 (Redis-Payload-Form):** am besten per `redis-cli` an einem in-flight Job; sonst durch die funktionale Zustellung (B1/A1) indirekt bestätigt.
- **A3-M-28 token_endpoint-Re-Validierung:** greift nur bei kompromittiertem/fehlkonfiguriertem Issuer-Discovery-Doc — per Code/Unit-Test abgedeckt.

---

## Ergebnis

- [ ] **A (E-Mail-Enc)** · [ ] **B (Webhook-Secret)** · [ ] **C (Egress fail-closed)** · [ ] **D (Offsite-SSRF/Admin)** · [ ] **E (Error-Scrub)** · [ ] **F (Git-Mirror-SSRF)** · [ ] **G (OIDC-SSRF)**

→ Alle anwendbaren grün = **Cluster 5 live bestätigt.**
