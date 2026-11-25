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

### TA-13 — Das Coverage-Gate misst überall 0% (Gate ist wirkungslos)

**Status: BEHOBEN (2026-06-21) — beim TA-02-Verifizieren entdeckt, Wurzel
gefunden, reiner Config-Fix.**

Das Symptom: `yarn test:coverage` meldete `All files | 0 | 0 | 0 | 0` — lokal und
in der CI (Node 24), mit beiden Providern (v8 und istanbul), bei jeder
include-Glob. Die Roh-Datei `coverage-final.json` war `{}` (0 Einträge). Folge:
bei 0 Gesamtzeilen wird `pct` zu „Unknown", die Thresholds werden **nie
ausgewertet**, der Lauf endet mit `exit 0` — ein **Falsch-Grün**. Das gesamte
Gate-2-Coverage-Gate war wirkungslos; der Ratchet lief ins Leere.

Die Wurzel (per Bisect von einer funktionierenden Minimal-Config zur
Projekt-Config): eine **Negations-Glob in `test.include`** (das `!`-Pattern, das
die `+`-benannten Testdateien ausschließen sollte). Unter Vitest 4 / tinyglobby
nullt eine Negation in `include` die gesamte v8-Coverage — Beweis: dieselbe Config
ohne die Negation misst `rate-limit.ts` mit 97%. Es gibt aktuell **null** solcher
`+`-Testdateien; die Negation war rein defensiv.

Fix: das Muster nach `test.exclude` verschoben
(`[...configDefaults.exclude, ...]`), Coverage wieder intakt. **Keine
Dependency-Änderung nötig.** Danach Threshold-Re-Pin auf den real gemessenen Floor
(~2pp unter Ist) — siehe TA-02. Volle Suite grün (exit 0).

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

**Status: BEHOBEN (2026-06-21) — nach TA-13-Fix vollständig.** (1) `CLAUDE.md`
Gate-2 + Testing-Abschnitt ehrlich gemacht (Ratchet erzwungen, 80/60 = Ziel).
(2) `hooks.server.ts` aus dem Exclude genommen — wird jetzt mitgemessen (0%, da
unit-seitig nicht importiert). (3) Nach dem TA-13-Fix misst die Coverage wieder
echt; die Thresholds sind auf den real gemessenen Floor (~2pp unter Ist)
re-gepinnt: global L54/S54/F54/B50, `#lib/server` L63/S62/F61/B55. Volle Suite
grün (exit 0). Damit fängt das Gate ab jetzt echte Regressionen — und das Projekt
hat real ~57% global / ~66% Server-Lines, deutlich besser als die alte „44%"-Fiktion.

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
SCIM-Token) sind jetzt in `#lib/server/auth/bearer-auth-gate.ts`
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

### TA-06 — „Attrappen-Tests greifen nicht" — Audit überstellt, geprüft

**Status: GEPRÜFT — Audit-Befund hält nicht stand, keine Änderung.** Alle drei
beanstandeten Tests sind bei Durchsicht legitim und behavioral:

- `yjs-history.test.ts` — testet die **echte** Extension-Logik
  (`YjsHistory.config.addCommands`): Command gibt false ohne Handler / wenn nichts
  zu undo/redo, true ohne Mutation beim `can()`-Probe, ruft den y-prosemirror-Helper
  nur bei echtem dispatch. Der „Dummy-State" ist das opake PM-State, das der Command
  gar nicht inspiziert — korrekt durchgereicht, keine Attrappe.
- `audit-mcp.test.ts` — testet die **Transformations-Logik** von `logMcpMutation`
  (Mapping auth→teamId/actorId, Metadata-Anreicherung apiKeyId/mcpTool/source,
  resourceId-Auslassung, DB-Fehler-Swallow + warn). `logAuditEvent` ist korrekt als
  **Boundary** gemockt — das ist Standard, nicht tautologisch. `resourceType` ist
  hartkodiert `'document'` → kein ungetesteter Zweig.
- `buildCollectionMenuItems.test.ts` — testet onSelect-**Verdrahtung** mit korrekten
  Args (`onDelete(id, name)`, `onExport(id, 'zip'/'html')`, …), Icons, testids,
  bedingte Items (rename/manage-access/share-folder), destructive/disabled-Flags.
  Weit mehr als „nur IDs".

### TA-07 — „Deny-Pfade nur Happy-Path" — Audit überstellt, geprüft

**Status: GEPRÜFT — Audit-Befund hält nicht stand, keine Änderung.**

- **Step-up** (`step-up.test.ts`): tampered/leere/abgelaufene Tokens abgelehnt,
  kein Cross-Session-Replay, factor-loser Caller unter enforce-MFA **BLOCKED**
  (A3-M-4), Faktor-Nutzer braucht trotzdem gültiges Step-up-Cookie. Deny-Pfade da.
- **MFA** (`mfa.test.ts`): Replay-Code abgelehnt (High-Water-Mark), Disable braucht
  gültigen Code und lehnt falschen ab, Login-Replay getestet.
- **Soft-Delete-Deny**: reich am Service-Level (dem richtigen Layer) — hocuspocus
  liefert null für getrashte Docs, backlinks P0-1/P0-2 (keine soft-deleted
  Source/Target), notify ignoriert getrashte, permissions=false bei soft-deleted,
  listComments-Tombstone. Der Lint-Gate ist Defense-in-Depth **obendrauf**, nicht der
  einzige Schutz. Einziger echter (kleiner) Rest: ein E2E-Level-Deny-Test — LOW.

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

**Status: OFFEN — Strategie-Entscheidung, blockt auf TA-11.** Nur `@smoke`
(≈ `auth.spec.ts`) gated; Feature-Specs (collections/documents/editor/groups/
settings) sind lokal-only → ein PR kann ein kaputtes Feature nach main mergen. Das
Gaten weiterer Specs setzt voraus, dass sie zuerst stabil sind (stabile
`data-testid`, event-basierte Waits — TA-11) und in CI reproduzierbar laufen (E2E-
Stack-Wiring: eigener isolierter Mailpit/SMTP, Port-Konflikte mit anderen Projekten
auflösen). Sinnvoll als eigener, fokussierter E2E-Sprint, nicht als Blind-Push.

→ **Geplant + dokumentiert** in `audit/2026-06-22-e2e-stack-and-dev-instance-plan.md`
(isolierter lokaler E2E-Stack + deploybare Dev-Instanz; Umsetzung beizeiten).

---

## LOW

### TA-10 — Zeit-Waits in `session.test.ts` — geprüft, keine Änderung

**Status: GEPRÜFT — größtenteils überstellt.** (Die Audit-Zeilennummern 630/661
existieren nicht; real 266-298.) Muster #1 (Z.266-280) ist ein Poll-mit-Deadline +
**Early-Exit** — kein fixer Sleep, also nicht flaky; `vi.waitFor` wäre nur
kosmetisch. Muster #2 (Z.298, fixer 200 ms) ist eine **Negativ-Assertion** („der
gedrosselte UPDATE feuert NICHT"); der Bump ist ein inline `void db.update().catch()`
in `validateSession`, nicht spybar ohne Prod-Refactor → kein sauberer event-basierter
Fix. Keine Cosmetic-Churn an robustem Code.

### TA-11 — E2E-Flakiness — teilweise gehärtet (beweisbar-sicher), Rest braucht Stack-Lauf

**Status: TEILWEISE.** Real bestätigt: harte `waitForTimeout` + fragile Selektoren.
Gehärtet (korrekt-by-construction, da Playwright web-first Assertions auto-warten):
`documents.spec.ts:34` und `editor.spec.ts:75` — redundante Debounce-Sleeps entfernt
(die folgende Assertion subsumiert sie). **Bewusst nicht angefasst:**
`documents.spec.ts:54` (beforeAll-Persistenz-Wait ohne folgende Assertion =
load-bearing; korrekter Fix bräuchte ein verifizierbares Save-/Index-Signal) und die
`data-testid`-Migration der fragilen Text-Selektoren. Grund: Die Feature-Specs laufen
**nicht** in CI (kein Sicherheitsnetz) und der lokale E2E-Stack ist hier nicht
zuverlässig hochzufahren — Orimoras Mailpit-Port (`:8025/9025`) ist von einem anderen
Docker-Projekt (outline-fork) belegt, SMTP ist in `.env` leer; eine Umkonfiguration
würde fremde laufende Projekte gefährden. Saubere TA-11-Vollendung = eigener Lauf mit
hochgefahrenem, isoliertem E2E-Stack (dann auch TA-09 sinnvoll).

### TA-12 — „Mock-Blindstellen" — gegenstandslos, geprüft

**Status: GEPRÜFT — Nicht-Befund.** Kein Test importiert `$app/stores` oder liest
den `page.data`-Mock; die `.data`-Zugriffe in Tests lesen Return-Werte von
load-Funktionen/API-Responses, nicht den Store-Mock. `page.data` zu befüllen wäre
Busywork ohne Nutzen.

---

## Meta-Befund: das Audit war bei „Testqualität" systematisch pessimistisch

Bei der Abarbeitung zeigte sich ein Muster: Die **Tiefe/Qualitäts-Befunde** des
Explore-Audits (TA-03, TA-05, TA-06, TA-07) hielten der Code-Prüfung **nicht**
stand — die beanstandeten Tests waren überwiegend bereits legitim und behavioral.
Echten Wert hatten die **Fakten-/Wiring-Befunde**: TA-01 (echter Bug), TA-04 (echte
Wiring-Lücke), TA-08 (reproduzierter Flake) und vor allem **TA-13** (kritisch: das
Coverage-Gate misst überall 0%). Konsequenz: keine Scheinhärtung bereits guter
Tests; Fokus auf die echten Lücken.

Direkte Antwort auf die Ausgangsfrage „greifen die Tests wirklich, sind sie
sinnvoll und aktuell?": Die Unit-/Integration-Tests **greifen** (Deny-Pfade,
Tenant-Isolation, Soft-Delete-Deny, Auth-Reject sind real abgedeckt) und sind
aktuell (Staleness-Strang clean). Die gravierende Schwäche liegt **nicht** in den
Tests selbst, sondern im **Coverage-Gate** (TA-13) und in der E2E-CI-Abdeckung
(TA-09).

## Bearbeitungsreihenfolge / Status

1. **TA-01** (echter Security-Bug) — BEHOBEN.
2. **TA-03** + **TA-05** — BEHOBEN (Audit überschätzt; reale Restlücken geschlossen:
   Cross-Tenant-Isolation `adminSetUserEmail`, `/api/metrics`-Gate).
3. **TA-04** (Brute-Force-Verdrahtung) — BEHOBEN (extrahiert + getestet).
4. **TA-02** (Coverage-Doku) — Doku behoben; Messung blockiert durch TA-13.
5. **TA-08** (Redis-Flake) — BEHOBEN.
6. **TA-06/07** — GEPRÜFT, Audit überstellt, keine Änderung nötig.
7. **TA-13** (Coverage-Gate misst 0%) — BEHOBEN (Negations-Glob in `test.include`
   war die Wurzel; Config-Fix + ehrlicher Threshold-Re-Pin, Gate misst wieder echt).
8. **Härtungsphase TA-09–12** — geprüft: **TA-12** gegenstandslos, **TA-10**
   robust/keine Änderung, **TA-11** teilweise gehärtet (2 beweisbar-sichere
   Fixes), **TA-09** + Rest-TA-11 brauchen einen isolierten E2E-Stack (eigener
   Sprint). Der Audit war auch bei den LOW-Findings überwiegend überstellt.
   </content>
