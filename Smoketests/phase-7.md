# Smoke-Test — Phase 7: Uploads-Backup-Rotation + Health-Sichtbarkeit (Audit Round 3, Cluster 8)

**Datum angelegt:** 2026-06-10
**Deckt ab:** Commit `f7fe34d` (Cluster 8).
**Findings:** A3-H-22 (Uploads-Backups werden rotiert), A3-H-23 (fehlschlagendes Uploads-Backup wird im Health-Check sichtbar).

> **Voraussetzung:** System-Admin-Zugang zu den Backup-Settings (`/settings/admin/backups`). Ein konfiguriertes Backup-Verzeichnis mit ein paar Läufen.

---

## A. A3-H-22 — Uploads-Archive werden rotiert

| #   | Schritt                                                                                                                 | Erwartet                                                                                  | OK? |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --- |
| A1  | Mehrere Backup-Läufe auslösen (mehr als `retentionDaily + retentionWeekly`), sodass viele `uploads-*.tar.gz` entstehen. | Nach der Rotation bleiben nur die **neuesten N** `uploads-*.tar.gz` (N = daily + weekly). | ☐   |
| A2  | Backup-Verzeichnis prüfen (`ls` im Backup-Volume).                                                                      | Alte Uploads-Archive sind **entfernt** — kein unbegrenztes Wachstum mehr.                 | ☐   |
| A3  | _(Nicht-Regression)_ DB-Dumps + Markdown-Exporte.                                                                       | Werden wie bisher korrekt rotiert (gleiche Retention).                                    | ☐   |

## B. A3-H-23 — Fehlschlagendes Uploads-Backup wird unhealthy gemeldet

| #   | Schritt                                                                                                                | Erwartet                                                                                       | OK? |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --- |
| B1  | Normalzustand: DB-Dump **und** Uploads-Backup frisch.                                                                  | Backup-Health: **grün**.                                                                       | ☐   |
| B2  | Uploads-Backup gezielt scheitern lassen (z. B. Uploads-Verzeichnis temporär unzugänglich machen) bei frischem DB-Dump. | Backup-Health: **unhealthy**, Meldung nennt „uploads/blob backup" — DB-Dump maskiert es nicht. | ☐   |
| B3  | Uploads-Backup veralten lassen (älter als das Freshness-Fenster, ~48 h) bei frischem DB-Dump.                          | Backup-Health: **unhealthy** („Uploads/blob backup is stale").                                 | ☐   |

---

## Hinweise

- **Gleiche Kadenz:** Uploads-Archive entstehen im selben Lauf wie der DB-Dump (DR-3) und teilen daher dieselbe Daily+Weekly-Retention.
- **Freshness-Fenster:** 48 h (2× tägliche Kadenz) — ein einzelner verpasster Lauf ist toleriert, ein echter Stillstand wird unhealthy.
- **Unit-Abdeckung:** `rotateBackups` prunt Uploads jenseits der Retention (DB-Rotation unverändert); `evaluateBackupHealth` wird unhealthy bei fehlendem/veraltetem Uploads-Backup hinter einem frischen DB-Dump.

---

## Ergebnis

- [ ] **A (Uploads-Rotation)** · [ ] **B (Uploads-Health sichtbar)**

→ Alle grün = **Cluster 8 live bestätigt** — damit ist die komplette HIGH-Klasse aus Audit Round 3 geschlossen.
