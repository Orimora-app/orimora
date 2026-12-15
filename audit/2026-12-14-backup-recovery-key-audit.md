# Backup-Schlüssel und Recovery-Code — Audit

**Datum:** 2026-12-14 · **Anlass:** Umzug einer Instanz auf eine neue Domain; Frage, ob der
Recovery-Code ein ähnliches Problem hat wie die Passkeys (PK-H-1). · **Modell-Triage:** Opus (Crypto/Auth)

## Ergebnis

Der Recovery-Code ist **nicht** an Domain oder Instanz gebunden. Der öffentliche age-Schlüssel
liegt in `app_settings`, die Off-site-Zugangsdaten sind mit `PUBLISHING_ENCRYPTION_KEY`
verschlüsselt. Beides zieht mit der Datenbank und den Secrets um. Zwei Schwächen im Umgang mit
dem Schlüssel wurden gefunden und behoben, eine dritte betrifft die Ablage der Backups.

| ID     | Severity | Befund                                                                                                                                                                                                                                                                        | Status                                                                                                                                                                                                                                                   |
| ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BK-M-1 | MEDIUM   | `api/admin/backup.setupEncryption` prüfte nur die Capability `settings.backup`. Eine gekaperte Admin-Session konnte den Schlüssel ersetzen, erhielt den neuen privaten Schlüssel und machte alle späteren Off-site-Backups für den Betreiber unlesbar. Spur nur im Audit-Log. | Behoben für Konten mit zweitem Faktor: `requireStepUp` nach dem Capability-Check; die Seite ruft über `fetchWithStepUp` auf. Ein Admin ohne zweiten Faktor in einem Team ohne MFA-Pflicht wird nicht erneut gefragt (weicher Gate in `auth/step-up.ts`). |
| BK-L-2 | LOW      | Der Betreiber konnte nicht prüfen, ob sein gespeicherter Recovery-Code zum aktuellen Schlüssel gehört. Sichtbar war nur der Fingerprint des öffentlichen Schlüssels; ein falscher oder veralteter Code fiel erst beim Restore auf.                                            | Behoben: Prüfung in der Backup-Seite. Der öffentliche Schlüssel wird im Browser aus dem Code abgeleitet (`lib/client/age-key.ts`, X25519 über WebCrypto) und sein Fingerprint verglichen. Der Code verlässt den Browser nicht.                           |
| BK-H-3 | HIGH     | Die mitgelieferten Compose-Dateien mounteten kein Volume unter `BACKUP_PATH`. Lokale Backups und die Statusdatei gingen bei jedem Redeploy verloren.                                                                                                                          | Behoben in PR #120 (named volume in `docker-compose.yaml` und `docker-compose.prod.yml`).                                                                                                                                                                |

## Offen

- **BK-I-4 (INFORMATIONAL):** Nach einer Rotation liegen Off-site-Artefakte zweier Schlüssel im
  selben Ziel, ohne Kennzeichnung, welcher Schlüssel welches Artefakt verschlüsselt hat. Der
  Bestätigungstext der Rotation sagt „nicht mehr wiederherstellbar"; tatsächlich bleiben alte
  Artefakte mit dem **alten** Code lesbar.
- **BK-I-5 (INFORMATIONAL):** Die SFTP-Replikation prüft keinen Host-Key (rclone ohne
  `known_hosts`). Die Artefakte sind age-verschlüsselt, ein Angreifer im Netzpfad könnte sie
  aber abfangen oder verwerfen und das SFTP-Passwort mitlesen.

## Empfohlene Reihenfolge

1. BK-H-3 ausrollen und auf einer laufenden Instanz verifizieren (Backup, Redeploy, Status bleibt).
2. Restore-Probe aus der Off-site-Kopie mit dem Recovery-Code.
3. BK-I-5 bewerten (Host-Key-Pinning in der Off-site-Konfiguration).
