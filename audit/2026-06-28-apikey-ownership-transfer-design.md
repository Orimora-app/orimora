# Design + Threat Model: API-Key Ownership-Transfer (E7)

- **Datum:** 2026-06-28
- **Typ:** Design- + Threat-Doc (das WAS/WIE). **Sicherheitskritisch (Auth)** — Sign-off abwarten, dann Code.
- **Status:** **Implemented 2026-06-28** (signed off; §7 = Variante A Default + opt-in B). Backend, 4 Endpunkte, UI (developer settings, EN/DE), 24 Tests — Commits `4473778`, `d1eff95`, `cca868a` auf `dev`. Offen: optionaler Cron für `expireStalePendingTransfers` (lazy-expiry deckt Korrektheit bereits ab).
- **Bezug:** Schließt **M-AUDIT-2** (`audit/2026-06-28-body-write-auth-quality-security-audit.md`) und ist der in `audit/2026-06-27-mcp-collab-write-yjs-design.md` §13 (E6/E7) geplante Ausweg für den mit dem Model-A-Release ausgelieferten Breaking Change.

---

## 1. Problem / Motivation

Mit dem Model-A-Release autorisiert ein API-Key als die **aktuellen** Capabilities seines Owners (Scope ∩ Owner-Caps ∩ accessMap ∩ ACL). Folge (CHANGELOG, bewusst): verliert der Owner die nötige Capability (Rollenwechsel, Gruppen-Umbau, Offboarding), gibt der Key **403**. Der einzige heutige Recovery-Pfad ist „dem Owner die Capability neu geben" — bei **Service-/Integrations-Keys** (Obsidian, n8n, CI) unpraktikabel oder unmöglich, wenn die Person das Team verlässt. Eine laufende Integration bricht ohne Self-Service.

**Kernbedürfnis:** Die **Owner-Bindung** eines bestehenden Keys an eine andere, geeignete Person übertragen können — **ohne den Token zu wechseln**, damit die Integration (die den Token in ihrer Config hält) ununterbrochen weiterläuft.

## 2. Ziele / Nicht-Ziele

**Ziele**

- Z1: Die Owner-Bindung (`apiKeys.userId`, die Capability-Quelle) eines Keys von A nach B übertragen.
- Z2: **Double-opt-in** — sowohl die abgebende Seite (aktueller Owner _oder_ Team-Admin) als auch B müssen aktiv zustimmen.
- Z3: Voll auditierbar (wer, an wen, wann, welcher Key), team-intern, fail-closed.
- Z4: Der Key-**Token bleibt gleich** (Integration läuft weiter) — explizit als Default; Token-Rotation ist optional (§7).

**Nicht-Ziele**

- N1: Keine echten **Service-Accounts** (nicht-menschliche Principals mit eigenständig vergebenen Caps) — das ist die tiefere, richtige Langfristlösung; E7 ist die pragmatische Brücke.
- N2: Kein team-übergreifender Transfer (strikt team-intern).
- N3: Keine Änderung an Scope/accessMap des Keys (nur die Owner-Bindung wandert).

## 3. Modell

„Ownership" eines Keys = `apiKeys.userId`. Daraus zieht der Key seine Capabilities (über `serviceActorForApiKey` → `loadUserCapabilities`). Ein Transfer ändert **nur** diese Bindung. Scope und accessMap (Collection-Grants) bleiben; die effektive Autorität ist danach `Scope ∩ B-Caps ∩ accessMap ∩ ACL(für B)`.

**Wichtige Konsequenz (gewollt, fail-closed):** Ist der Key auf Collection C gescoped, B kann C aber nicht lesen, verliert der Key den C-Zugriff — die ACL wird für den neuen Owner ausgewertet. Kein impliziter Zugewinn.

## 4. Flow (State Machine)

`pending → accepted` | `pending → cancelled` | `pending → expired`

1. **Initiate** (abgebende Seite): aktueller Owner _oder_ Team-Admin schlägt Transfer `key → toUser` vor. Erzeugt einen `pending`-Datensatz (Ablauf z. B. 7 Tage). Notification an `toUser`.
2. **Accept** (Empfänger): nur `toUser` selbst. Setzt `apiKeys.userId = toUser` in einer Transaktion + Audit + Transfer `accepted`. Notification an Initiator.
3. **Cancel/Decline:** Initiator _oder_ Empfänger kann einen `pending`-Transfer abbrechen.
4. **Expire:** ein BullMQ-Cleanup setzt überfällige `pending` auf `expired` (oder lazy beim Lesen).

Pro Key höchstens **ein** `pending`-Transfer gleichzeitig.

## 5. Daten & API

**Tabelle `api_key_ownership_transfers`** (eigene Tabelle für Auditierbarkeit statt Spalte am Key):
`id, api_key_id (FK→apiKeys, onDelete cascade), team_id, from_user_id (onDelete set null), to_user_id (onDelete cascade), status, created_by_id, created_at, responded_at, expires_at`.

**Endpunkte (interne Action-API, Cookie-Session):**

- `POST /api/apiKeys.transferOwnership.initiate` `{ keyId, toUserId }`
- `POST /api/apiKeys.transferOwnership.accept` `{ transferId }`
- `POST /api/apiKeys.transferOwnership.cancel` `{ transferId }`
- `GET  /api/apiKeys.transferOwnership.list` (eingehend/ausgehend, für die UI)

**Writes** auf `apiKeys` + die Transfer-Tabelle laufen über das **`apiKeys`-Repository** bzw. ein neues `apiKeyOwnershipTransfers`-Repository (Pflicht: `lint:repo-boundary`).

**Autorisierung (zwei Ebenen, wie immer):**

- _Initiate:_ Capability (z. B. bestehende API-Key-Verwaltungs-Capability oder Team-Owner) **und** Resource-Check: der Initiator ist Owner des Keys _oder_ Team-Admin; Key gehört zum Team.
- _Accept:_ der eingeloggte User **ist** `toUserId`; selbe Team-Zugehörigkeit; Transfer ist `pending` und nicht abgelaufen.
- _Cancel:_ Initiator oder Empfänger des konkreten Transfers.

## 6. Threat Model

| ID         | Bedrohung                                                                                                                                                                                                                          | Bewertung                                                                        | Mitigation                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T-E7-1** | **Privilege Escalation** — A (niedrige Rechte) hält den Token in seiner Integration und transferiert die Owner-Bindung an B (hohe Rechte); danach wirkt der unveränderte Token mit B-Caps, obwohl A den Token weiter kontrolliert. | **HÖCHSTES Risiko**, dem Feature inhärent (Token bleibt absichtlich gleich, Z4). | **Double-opt-in als Consent-Grenze:** B muss _explizit_ akzeptieren und sieht dabei Scope + Collection-Grants des Keys („du leihst diesem Token deine Rechte"). Autorität bleibt auf `Scope ∩ accessMap ∩ ACL` begrenzt (kein Vollzugriff). Vollständiger Audit-Trail. **Empfehlung:** B beim Accept eine klare Consent-UI zeigen + optional Token-Rotation anbieten (§7). |
| **T-E7-2** | **Unaufgeforderte Übergabe** — ein Key wird einem ahnungslosen High-Priv-User „untergeschoben".                                                                                                                                    | Mittel                                                                           | Ohne Accept passiert nichts; reiner `pending` ändert keine Autorität.                                                                                                                                                                                                                                                                                                      |
| **T-E7-3** | **Diebstahl der Autorität** — ein High-Priv-User reißt einen fremden Key an sich.                                                                                                                                                  | Mittel                                                                           | Initiate nur durch aktuellen Owner oder Team-Admin; Self-Accept allein reicht nicht.                                                                                                                                                                                                                                                                                       |
| **T-E7-4** | **Repudiation** — „ich habe nie transferiert".                                                                                                                                                                                     | Mittel                                                                           | Beide Aktionen (initiate/accept) mit Actor + IP + Zeit ins Audit-Log (`logAuditFromEvent`), unveränderlich.                                                                                                                                                                                                                                                                |
| **T-E7-5** | **Token-Leak im Flow**                                                                                                                                                                                                             | Niedrig                                                                          | Der Token wird **nie** angezeigt/übertragen — nur die Owner-Bindung wandert. Kein Secret im Payload/Log.                                                                                                                                                                                                                                                                   |
| **T-E7-6** | **Race / Doppel-Accept**                                                                                                                                                                                                           | Niedrig                                                                          | Status-Maschine + `WHERE status='pending'` als Guard; max. ein `pending` pro Key; Accept idempotent.                                                                                                                                                                                                                                                                       |
| **T-E7-7** | **Stale `pending` / DoS**                                                                                                                                                                                                          | Niedrig                                                                          | Expiry (7 T) + Rate-Limit auf initiate.                                                                                                                                                                                                                                                                                                                                    |
| **T-E7-8** | **Verwaiste Bindung** bei Account-Löschung von A oder B                                                                                                                                                                            | Niedrig                                                                          | FKs: `from_user_id` set null, `to_user_id`/`api_key_id` cascade; Account-Löschpfad zieht Keys/Transfers mit (DSGVO).                                                                                                                                                                                                                                                       |

**Sicherheits-Kernaussage:** Die Eskalation T-E7-1 ist nicht _eliminierbar_, solange der Token absichtlich gleich bleibt — sie wird auf eine **bewusste Consent-Entscheidung von B** reduziert (analog OAuth-Consent: „diese Anwendung handelt mit meinen Rechten"). Wer das nicht will, nutzt die optionale Token-Rotation (§7) für einen sauberen Schnitt.

## 7. Offene Entscheidung: Token-Rotation beim Transfer

- **Variante A (Default, Z4):** Token bleibt → Integration läuft ununterbrochen weiter. Eskalations-Restrisiko via Consent + Audit getragen.
- **Variante B (opt-in beim Accept):** Token wird rotiert → der alte Halter (A) verliert den Zugriff; B muss den neuen Token in die Integration eintragen. Sauberer Schnitt, aber kurze Unterbrechung + Re-Config.

**Empfehlung:** Default A, mit „Token beim Übernehmen neu erzeugen"-Checkbox für B. Deckt beide Bedürfnisse ab.

## 8. Reihenfolge / Umsetzung (nach Sign-off)

1. Migration: Tabelle `api_key_ownership_transfers` (+ Snapshot, Hand-Migration wg. Drift-Hinweis).
2. Repository (`apiKeyOwnershipTransfers`) + `apiKeys`-Repo-Methode `setOwner` (repo-boundary).
3. Service `services/api-key-ownership.ts` (initiate/accept/cancel/expire) mit Zwei-Ebenen-Authz + Audit + Notifications. **Tests zuerst** (inkl. aller Deny-Pfade + T-E7-1/3/6).
4. Endpunkte (4 Action-Routes), Zod-validiert.
5. Optional Token-Rotation (Variante B) als Accept-Flag.
6. Minimal-UI (Settings → API-Keys → „Owner übertragen" + eingehende Anfragen).
7. CHANGELOG: Recovery-Pfad für den Model-A-Breaking-Change dokumentieren.

## 9. Abgrenzung

Echte Service-Accounts (N1) bleiben die empfohlene Langfristlösung und sollten als eigener Workstream geführt werden; E7 ist die auditierte Brücke, bis es sie gibt.
