# Test-Audit & Verbesserungsplan — 2026-06-21

> Ergebnis des kritischen Test-Suite-Audits (5 Stränge: Mock-Nutzen, Staleness,
> Security-Pfad-Tiefe, E2E-Realität, Test-Infra/Flakiness) plus die dabei
> entdeckten Code-Befunde. Severity-Taxonomie wie in `CLAUDE.md` (HIGH/MEDIUM/
> LOW/INFORMATIONAL). Finding-IDs `TA-NN` sind im Code referenzierbar.

## Ausgangslage (Fakten)

- 207 Testdateien, 1898 Tests, 1866 grün, 32 geskippt (2 Integration-Dateien
  gaten korrekt ohne externe Tools/Key). Lauf ~43 s, exit 0.
- 0 `.only`, 0 `expect(true)`-Tautologien, keine Snapshots, keine
  auskommentierten Tests. Staleness-Strang: **clean**.
- DB-Isolation: Transaktion+Rollback pro Datei (`useTestTransaction`), nur 4
  benannte `getSharedTestDb()`-Race-Tests mit explizitem Cleanup. **A+**.

---

## HIGH

### TA-01 — SCIM Last-Admin-/Off-Boarding-Schutz wird per PUT/PATCH umgangen (echter Bug)

**Status: BEHOBEN (2026-06-21).**

Der Last-Admin-Lockout-Schutz (A3-M-10), die Credential-Revokation (A3-M-13) und
die Collab-Socket-Terminierung (A3-M-12) hingen ausschließlich an
`deactivateUser` — dem **DELETE**-Verb. Die Pfade **PUT** (`updateUserAttributes`,
`active:false`) und **PATCH** (`active:false`) sowie der Provision-Upsert
(`provisionUser`, `becomingSuspended`) setzten `suspendedAt` roh, ohne jeden
dieser Schutzmechanismen.

`PATCH active:false` ist der kanonische Deprovisioning-Call von Okta/Entra ID —
also war der **häufigste** Pfad ungeschützt, der seltene (DELETE) geschützt.

Folgen:

1. **Tenant-Lockout:** SCIM-Client (oder kompromittiertes SCIM-Token) konnte den
   letzten Admin via PUT/PATCH deaktivieren → niemand mehr administrierbar.
2. **Unvollständiges Off-Boarding:** ein per PATCH „deaktivierter" Mitarbeiter
   behielt aktive Sessions, API-Keys und OAuth-Tokens (keine Revokation) sowie
   offene Collab-Sockets.

**Fix:** Alle `active`-Übergänge laufen jetzt durch **einen** geschützten Pfad
(`updateUserAttributes`): Last-Admin-Guard + `revokeUserCredentials` +
`terminateUserCollabConnections`. `deactivateUser` und der Update-Zweig von
`provisionUser` delegieren dorthin (DRY, kein Verb kann den Schutz mehr umgehen).
Regressions-Tests decken jeden Verb-Pfad ab.

### TA-02 — Coverage-Politik ≠ Coverage-Realität

**Status: offen.**

`CLAUDE.md` verspricht „≥80% Server / ≥60% lib". Erzwungen in `vitest.config.ts`:
`global lines/statements 44, functions 52, branches 77`; `src/lib/server/** 50/50/50/77`.
Aus Coverage **vollständig ausgeschlossen**: `src/routes/**` (ADR 0003),
`src/**/*.svelte`, **`src/hooks.server.ts`** (Auth/SSRF/Rate-Limit/Brute-Force-Gate).

Die „80%" ist ein aspirationaler Ratchet-Plan (+2pp/Sprint), kein Gate. Wer der
Doku vertraut, überschätzt die Absicherung um ~Faktor 1,7.

**Status: BEHOBEN (2026-06-21) — „Beides".** (1) `CLAUDE.md` Gate-2 + Testing-
Abschnitt sagen jetzt ehrlich: erzwungen wird der Ratchet (realer Floor in
`vitest.config.ts`), 80/60 sind das **Ziel**. (2) `hooks.server.ts` ist nicht mehr
aus der Coverage ausgeschlossen — die sicherheitskritische Logik wurde via TA-04
in ein gemessenes Modul (`bearer-auth-gate.ts`) extrahiert, der Rest wird jetzt
mitgemessen. Hinweis: der lokale v8-Provider liefert auf diesem Volume 0% (kaputt);
die echte Zahl misst die CI. Fällt der globale Floor (44%) durch die Aufnahme,
folgt ein 1-Zeilen-Re-Pin der Thresholds auf den CI-gemessenen Stand.

### TA-03 — `adminSetUserEmail` (Admin-Override) — Audit überschätzt, Restlücken geschlossen

**Status: BEHOBEN (2026-06-21).** Der **Service** war bereits getestet (Non-Admin,
Happy-Path + DB-Write, E-Mail-Kollision). Echte Restlücken ergänzt in
`email-change.test.ts`: **Cross-Team-Isolation** (Admin von Team A darf Target aus
Team B nicht umschreiben → „User not found", nicht enumerierbar) und der
Same-Email-Noop. Der Route-Guard (403 Nicht-System-Admin, Step-up) bleibt bewusst
ungetestet — thin route nach ADR 0003, aus Coverage ausgeschlossen.

---

## MEDIUM

### TA-04 — Brute-Force-Gate-Verdrahtung in `hooks.server.ts` ungetestet

**Status: BEHOBEN (2026-06-21).** Die Primitive waren schon abgedeckt; die
**Verdrahtung** saß ungetestet in der `Handle`. Beide Bearer-Gates (API-Key +
SCIM-Token) sind jetzt in `$lib/server/auth/bearer-auth-gate.ts`
(`resolveApiKeyAuth` / `resolveScimTokenAuth`) extrahiert — `hooks.server.ts` ruft
sie nur noch auf (verhaltensgleich, volle Suite grün). Neue
`bearer-auth-gate.test.ts` (echtes Redis + Test-DB) pinnt: gültiges Token
authentifiziert **ohne** das Fehlerbudget zu verbrauchen, jeder Reject (ungültig /
suspendierter Owner) zählt hoch, und nach `BEARER_FAIL_LIMIT` Fehlversuchen wird
der DB-Lookup übersprungen (throttled) — auch für ein gültiges Token. Schließt
zugleich den vom Security-Audit als P0 markierten SCIM-Token-Gate.

### TA-05 — Timing-safe Secret-Vergleiche (Reject-Pfad) — Audit-Annahme korrigiert

**Status: BEHOBEN (2026-06-21).** „Webhook-Verifikation" war eine Fehlannahme des
Audits: Orimora-Webhooks sind **ausgehend** signiert (`signPayload`) und getestet
— es gibt keinen eingehenden Webhook-Verify-Pfad. Die realen timing-safe Vergleiche
sitzen in Auth/Services (alle getestet) und zwei Routen: `cron.cleanup` (401-Reject
bereits getestet) und **`/api/metrics`** (war ungetestet). Neue `metrics.test.ts`
pinnt den Token-Gate: 404 disabled, 401 bei fehlendem/falschem Token (gleiche und
abweichende Länge), 200 + `no-store` bei korrektem Token.

### TA-06 — Schein-Sicherheit: Attrappen-Tests greifen nicht

**Status: offen.**

- `yjs-history.test.ts` — künstlicher Yjs-Manager, Dummy-State `{tag:'s1'}`;
  testet die Attrappe, nicht die echte Historie.
- `audit-mcp.test.ts` — teils tautologisch: Form gegen das **gemockte**
  `logAuditEvent`.
- `buildDocumentMenuItems`/`buildCollectionMenuItems.test.ts` — nur Item-IDs,
  nicht Labels/Icons/i18n (kaputte Übersetzung fiele nicht auf).

### TA-07 — Step-up/MFA-Deny-Pfad nur Happy-Path

**Status: offen.** „falscher Faktor wird abgelehnt" fehlt; Soft-Delete-Deny nur
über den Lint-Gate, kein E2E/Integration der die 404/leer-Antwort beweist.

### TA-08 — Redis-Warm-up fehlt in der vitest-Suite

**Status: BEHOBEN (2026-06-21).** Empirisch bestätigt: ein voller Lauf fiel mit
„Stream isn't writeable and enableOfflineQueue options is false" aus, der Re-Run
war grün — genau dieser Flake. Ursache: `enableOfflineQueue:false` lässt den
ersten Redis-Befehl pro Worker werfen, bis der Socket `ready` ist; `warmRedis()`
läuft nur in `hooks.server.ts`, nicht im Test-Setup.

Statt einer breiten globalen Warm-up (würde jeden Worker — auch reine Unit-Tests
ohne Redis — zu einer Verbindung zwingen und bei Redis-down 5 s/Worker warten) der
Wurzel-Fix in `redis.ts`: `enableOfflineQueue: config.nodeEnv === 'test'`. Im
Test-Runner wartet das erste Kommando auf den Handshake statt zu flaken;
Produktion/Dev bleiben fail-fast. Verifiziert über 4 volle Läufe (0 Fehler). Die
verbleibenden „Stream isn't writeable"-Logzeilen stammen aus den absichtlichen
fail-closed-Tests (`webauthn-challenge-store.test.ts`), die Redis bewusst
unerreichbar machen — deterministisch und asserted, kein Flake.

### TA-09 — E2E faktisch fast nicht in CI

**Status: offen (bewusste Strategie, aber Lücke).** Nur `@smoke` (≈ `auth.spec.ts`)
gated. Feature-Specs (collections/documents/editor/groups/settings) sind lokal-only
→ ein PR kann ein kaputtes Feature nach main mergen. Neue UI ohne E2E:
AI-Settings (Modelle laden), E-Mail-Wechsel-Flow, Owner/Member-UI.

---

## LOW

### TA-10 — Echte Zeit-Waits statt Fake-Timers

`session.test.ts:630,661` pollt DB-Throttle mit festen 25/200 ms → unter CI-Last
Flake-Risiko. `vi.useFakeTimers()` nirgends genutzt. Umstellen auf `vi.waitFor`.

### TA-11 — E2E-Flakiness-Quellen

Harte `waitForTimeout(600/1500)` (`documents.spec.ts:34,54`), i18n-Regex-Selektoren
(`collections.spec.ts:32`), Skips bei leerem Workspace (sehen grün aus).
Event-basierte Waits + stabile `data-testid`.

### TA-12 — Mock-Blindstellen

`app-stores.ts` `page.data = {}` leer → Route-Daten-Tests laufen ins Leere.
`app-navigation.ts` unvollständig (`beforeNavigate`/`onNavigate` fehlen).

---

## Bearbeitungsreihenfolge

1. **TA-01** (echter Security-Bug) — BEHOBEN.
2. **TA-03** + **TA-05** — BEHOBEN (beide vom Audit überschätzt; reale Restlücken
   geschlossen: Cross-Tenant-Isolation `adminSetUserEmail`, `/api/metrics`-Gate).
3. **TA-04** (Brute-Force-Verdrahtung).
4. **TA-02** (Coverage-Doku ehrlich machen) + **TA-08** (Redis-Warm-up).
5. **TA-06/07** (Attrappen-Tests härten, Deny-Pfade).
6. **TA-09/10/11/12** (E2E-Härtung, Flakiness) — größerer Brocken, eigene Phase.
   </content>
