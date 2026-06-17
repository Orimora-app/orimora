# Smoke-Test — Phase 8: MEDIUM-Findings (Audit Round 3, Cluster 9–14)

**Datum angelegt:** 2026-06-10
**Deckt ab:** alle 17 umsetzbaren MEDIUMs (Commits `b1b9e22` … `30507ae`).
**Findings:** M-2, M-4, M-21, M-22, M-23, M-30, M-31, M-32, M-33, M-34, M-35, M-36, M-37, M-38, M-39, M-40, M-41.

> Viele Mediums sind interne Korrektheit (Atomarität, Migrationen, Fail-Isolation, Coverage) ohne manuellen UI-Smoke — die sind durch Unit-/Integrationstests abgedeckt. Diese Liste enthält nur die **manuell verifizierbaren**.

---

## A. Auth/MFA (M-2, M-4)

| #   | Schritt                                                                                                                                                          | Erwartet                                                                                | OK? |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --- |
| A1  | Team auf **enforce-MFA** stellen. Mit einem **faktorlosen** Nutzer (Magic-Link, kein TOTP/Passkey) ein Dokument **live** über den Editor (Collab-Socket) öffnen. | **Abgelehnt** — Socket-Auth verweigert (vorher: editierbar). _(M-2)_                    | ☐   |
| A2  | Als **SSO-Nutzer ohne lokalen Faktor** unter enforce-MFA eine step-up-gegatete Admin-Aktion versuchen (z. B. enforce-MFA deaktivieren).                          | **Blockiert** mit „enrol a factor" (`step_up_factor_required`), kein Soft-Pass. _(M-4)_ | ☐   |
| A3  | _(Nicht-Regression)_ Team **ohne** enforce-MFA: faktorloser Nutzer macht dieselben Aktionen.                                                                     | Funktioniert wie bisher (Soft-Gate aktiv).                                              | ☐   |

## B. Webhooks-Trusted-Egress (M-22)

| #   | Schritt                                                                | Erwartet                                                     | OK? |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------ | --- |
| B1  | Als **Editor/Member** (nicht Admin) einen Webhook anzulegen versuchen. | **403** — nur Admins haben `developer.webhook`.              | ☐   |
| B2  | Als **Admin** einen Webhook anlegen.                                   | Funktioniert (bewusster Trusted-Egress, jetzt dokumentiert). | ☐   |

## C. Audit-Log ohne Titel (M-21)

| #   | Schritt                                                                                             | Erwartet                                                                        | OK? |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --- |
| C1  | Ein Dokument anlegen/löschen, dann (falls Audit-Export aktiv) die exportierten Audit-Events prüfen. | Metadaten enthalten **keine** Dokumenttitel mehr — nur IDs (collectionId etc.). | ☐   |
| C2  | _(Nicht-Regression)_ Audit-UI (`/settings/admin/audit`).                                            | Zeigt wie bisher `resourceType (resourceId…)` — keine sichtbare Änderung.       | ☐   |

## D. Share-Idempotenz (M-36)

| #   | Schritt                                                                          | Erwartet                                                                | OK? |
| --- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --- |
| D1  | Ein Dokument **zweimal** öffentlich teilen (Share erstellen, schließen, erneut). | Derselbe Share/URL — **kein** Duplikat, Revoke erfasst ihn vollständig. | ☐   |

## E. Cron-Cleanup-Fail-Isolation (M-40)

| #   | Schritt                                                        | Erwartet                                                                                                                                      | OK? |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| E1  | Cron-Cleanup auslösen (Bearer `CRON_SECRET`). Response prüfen. | 200 mit Ergebnis pro Sweep + leerem `errors`-Array. Bei einem fehlerhaften Sweep: 200 mit `errors`-Eintrag, restliche Sweeps liefen trotzdem. | ☐   |

## F. Backup-Retention (M-33)

| #   | Schritt                                                         | Erwartet                                                                | OK? |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------- | --- |
| F1  | Nach mehreren Deploys mit Migrationen das Backup-Volume prüfen. | `pre-migration-*.dump` werden auf die neuesten N (Default 10) begrenzt. | ☐   |

## G. SCIM-Audit (M-11)

| #   | Schritt                                                                                                | Erwartet                                                                        | OK? |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | --- |
| G1  | Per SCIM einen Nutzer provisionieren/deaktivieren bzw. eine Gruppe syncen, dann Audit-Log/SIEM prüfen. | `scim.*`-Events erscheinen — Actor leer (null), `metadata.scimTokenId` gesetzt. | ☐   |
| G2  | Als Admin ein SCIM-Token erstellen/widerrufen.                                                         | `scim.token.create/revoke` mit dem Admin als Actor.                             | ☐   |

## H. Collab-Socket-Terminierung (M-12)

| #   | Schritt                                                                                            | Erwartet                                                                                                           | OK? |
| --- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --- |
| H1  | Nutzer A öffnet ein Dokument **live** (Editor). Admin **suspendiert** A (oder SCIM-Deaktivierung). | A's Live-Socket wird **sofort** geschlossen — A editiert/empfängt nicht mehr (vorher: bis natürlicher Disconnect). | ☐   |
| H2  | _(Nicht-Regression)_ A versucht danach erneut zu verbinden.                                        | Verbindung wird beim Connect abgelehnt (bestehendes Gate).                                                         | ☐   |

---

## Rein intern / per Test abgedeckt (kein manueller Smoke)

- **M-30** (IDENTITY_ENCRYPTION_KEY im Weak-Key-Check) · **M-31/M-32** (Migration-Retry atomar + Typ-Drift-Check) · **M-35/M-37** (Restriction-/Tag-Atomarität) · **M-38** (Dashboard-Service-Extraktion) · **M-39** (Coverage-Floor +2pp) · **M-41** (Publishing-Webhook-Delivery-Tests).
- **M-23/M-34** sind Doku (`subprocessors.mdx` EN+DE; DR-Restore-Drill-Runbook).

## Offen

- Keine. Auch die zuvor zurückgestellten **M-11** (SCIM-Audit) und **M-12**
  (Collab-Socket-Terminierung) sind jetzt umgesetzt (Abschnitte G/H) — die
  Infra-Voraussetzungen (`actorId: string | null`; per-User-Connection-Registry)
  wurden mitgeliefert. Damit ist die **gesamte MEDIUM-Klasse geschlossen**.

---

## Ergebnis

- [ ] **A (Auth/MFA)** · [ ] **B (Webhook-Gate)** · [ ] **C (Audit ohne Titel)** · [ ] **D (Share-Idempotenz)** · [ ] **E (Cron-Isolation)** · [ ] **F (Backup-Retention)** · [ ] **G (SCIM-Audit)** · [ ] **H (Collab-Socket-Kill)**

→ Alle anwendbaren grün = **MEDIUM-Cluster live bestätigt.**
