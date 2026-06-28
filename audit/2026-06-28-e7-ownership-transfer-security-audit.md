# Security-Audit: API-Key Ownership-Transfer (E7)

- **Datum:** 2026-06-28
- **Typ:** Fokussiertes Security-Audit des E7-Features **vor** dem main-Release. Rein lesend + ein Fix.
- **Scope:** Commits `4473778` (Backend), `d1eff95` (Endpunkte), `cca868a` (UI) auf `dev`. Geprüft gegen das Threat-Model in `audit/2026-06-28-apikey-ownership-transfer-design.md` §6.
- **Ergebnis:** Kein HIGH/MEDIUM. Ein LOW-Finding (Consent-UI zeigt den Key-Scope nicht) — **gefixt**. Threat-Model-Punkte am Code verifiziert.

---

## Threat-Model-Verifikation (T-E7-\*)

- **T-E7-1 (Privilege Escalation) — kontrolliert.** Ownership wandert ausschließlich über `accept`, das nur der benannte Empfänger ausführen kann (`t.toUserId !== actor.userId → AuthzError`). Die Autorität bleibt `Scope ∩ Empfänger-Caps ∩ accessMap ∩ ACL` (der Key zieht die Caps zur Request-Zeit über `serviceActorForApiKey`). Der Eskalations-Restpfad (alter Token-Halter behält bei Nicht-Rotation Zugriff mit den Rechten des Empfängers) ist by-design auf die **bewusste Zustimmung** des Empfängers reduziert + auditiert. **Aber:** die Zustimmung war unvollständig informiert → siehe **E7-L-1** (gefixt).
- **T-E7-2/3 (untergeschoben / Diebstahl) — sicher.** `initiate` nur durch Owner oder Team-Admin (`key.userId !== actor.userId && !isTeamAdmin → AuthzError`); reiner `pending`-Status ändert keine Autorität; `accept` ausschließlich durch den Empfänger.
- **T-E7-4 (Repudiation) — abgedeckt.** initiate/accept/cancel schreiben Audit-Events (`api_key.ownership_transfer_*`) mit Actor + Resource. Metadaten enthalten nur IDs (transferId/toUserId/fromUserId) — **kein Token, keine E-Mail** (verifiziert).
- **T-E7-5 (Token-Leak) — sicher.** Der Token wandert nie mit; nur die Owner-Bindung. Bei opt-in-Rotation wird der neue Token einmalig im Response-Body an die authentifizierte Empfänger-Session zurückgegeben, nie geloggt. `rotateApiKeyToken` ist team-scoped und invalidiert den alten Hash (test-belegt).
- **T-E7-6 (Race / Doppel-Accept) — sicher.** `accept` lädt den Transfer mit `.for('update')` (Row-Lock), prüft `status==='pending'`, und der `accepted`-Update ist auf `status='pending'` gefiltert. Plus der partielle Unique-Index `akot_one_pending_per_key` als harter Backstop; `initiate` kapselt die 23505 in einem Savepoint.
- **T-E7-7 (Stale/DoS) — abgedeckt.** Expiry (7 T) + lazy-expiry im `accept` + `expireStalePendingTransfers`. (Cron-Verdrahtung optional, Korrektheit bereits gegeben.)
- **T-E7-8 (verwaiste Bindung) — sicher.** FKs: `to_user_id`/`api_key_id` cascade, `from_user_id`/`created_by_id` set null.

**Weitere geprüfte Flächen:** Mandantentrennung (alle Queries `teamId`-scoped; Cross-Team → uniform 403, keine Enumeration); Zod-Validierung (uuid) an allen Endpunkten; Capability-Gate (`developer.api_key`) + Step-up auf initiate/accept; Writes über Repos (repo-boundary grün); `cancel` bewusst nicht capability-gated (nur Status-Transition, Service erzwingt Party-or-Admin).

---

## Findings

### E7-L-1 (LOW) — Consent-UI zeigt den Key-Scope nicht vor der Annahme — **GEFIXT**

Das Threat-Model (T-E7-1) sieht vor, dass der Empfänger beim Accept **Scope + Collection-Grants** des Keys sieht („du leihst diesem Token deine Rechte"). Die ausgelieferte `IncomingApiKeyTransfers`-UI zeigte aber nur Key-Name + Absender, **nicht den Scope** (`read`/`write`/`admin`). Damit war die Zustimmung unvollständig informiert: ein Empfänger könnte einen `admin`-scoped Key annehmen, ohne dessen Reichweite zu sehen. Severity LOW (Kern-Consent + Audit existieren; nur der Detailgrad fehlte).

**Fix:** `listOwnershipTransfers` führt jetzt `keyScopes` mit; die Accept-Zeile zeigt die Scopes als Badges, sodass der Empfänger vor der Annahme sieht, mit welcher Reichweite der Key handelt.

### Informational

- **I-1 — `accept` re-validiert den Empfänger-Account nicht (aktiv/nicht suspendiert).** Mitigiert mehrfach: ein suspendierter User hat keine gültige Session; `actor.teamId`-Scoping macht einen Team-Wechsel zu „not found"; und selbst bei Übergabe an einen suspendierten Owner lehnt `bearer-auth-gate` (`!user.suspendedAt`) den Key fail-closed ab. Kein Fix nötig.
- **I-2 — `initiate` ist auf `developer.api_key` gegated.** Ein vollständig offboardeter Owner ohne diese Capability kann seinen eigenen Key nicht selbst übertragen — das übernimmt dann ein Team-Admin (Pfad existiert). Bewusste Authz-Wahl, kein Defekt.
- **I-3 — Kein dediziertes Rate-Limit auf `initiate`.** Pro Key nur ein `pending` möglich; Missbrauchsfläche gering. Bei Bedarf später ein Bucket analog L-2/L-3.
