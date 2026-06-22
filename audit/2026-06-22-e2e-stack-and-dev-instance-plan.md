# Task-Plan: Isolierter E2E-Stack + deploybare Dev-Instanz — 2026-06-22

> **Status: GEPLANT, nicht umgesetzt.** Nur Dokumentation. Folge-Task aus der
> Test-Audit-Härtungsphase (`audit/2026-06-21-test-audit-improvement-plan.md`,
> Findings **TA-09** und Rest-**TA-11**). Umsetzung „beizeiten".

## Motivation (zwei verbundene Lücken)

1. **E2E faktisch nur lokal/manuell, nicht reproduzierbar (TA-09/TA-11).** Nur die
   Auth-Smoke läuft in CI; die Feature-Specs (collections/documents/editor/groups/
   settings) sind lokal-only. Lokal lassen sie sich aktuell **nicht zuverlässig**
   fahren — siehe „Befund" unten.
2. **`dev` ist ungetestet deployt.** Aktuell wird rein lokal getestet; es gibt keine
   laufende `dev`-Instanz, gegen die man `dev` vor dem `main`-Deploy verifizieren
   kann. Ein echter Deploy-Smoke-Test gegen eine Dev-Instanz fehlt.

Beide Lücken teilen sich dieselbe Grundlage: einen **isolierten, reproduzierbaren
App-Stack**. Darum gemeinsam geplant.

## Befund (warum es heute lokal nicht läuft)

Ermittelt während des Test-Audits:

- **Magic-Link-Login braucht echtes SMTP↔Mailpit.** `e2e/global-setup.ts` →
  `helpers/auth.ts` loggt via Magic-Link ein und liest den Token aus Mailpits
  HTTP-API (`http://localhost:9025/api/v1/messages`).
- **Port-Konflikt:** `:9025` ist von **`outline-fork-mailpit`** belegt (anderes,
  dauerhaft laufendes Docker-Projekt). Orimoras eigenes Mailpit mappt in
  `docker-compose.yml` auf `:1026` (SMTP) / `:8025` (Web). → Test liest das falsche
  Postfach.
- **SMTP unkonfiguriert:** `.env` hat `SMTP_HOST=` leer → die App schickt gar keine
  Mail an ein lokales Mailpit.
- **App-Port:** Playwright erwartet `:4000` (`baseURL`), `webServer.command` ist aber
  `yarn dev` (= Vite, Default `:5173`). Die CI baut + serviert dagegen den
  adapter-node-Build auf `:4000`. → Lokal Port-/Modus-Mismatch.
- **Geteilte Dev-DB:** `orimora-postgres` (`:5433`, DB `knowledgebase`) ist die
  **Dev**-DB. E2E würde echte Dokumente/Gruppen anlegen → Dev-Daten verschmutzen,
  Tests von Dev-Zustand abhängig machen (kein sauberer Startzustand).

**Wichtig:** Die **CI** macht es bereits richtig — `.github/workflows/ci.yml` startet
pro Lauf frische Postgres/Redis/Mailpit-Service-Container (isolierter Stack). Die
Lücke ist nur die **lokale** Reproduktion, ohne die laufende Multi-Projekt-Umgebung
anzufassen. `ci.yml` ist die Vorlage.

---

## Workstream A — Lokaler isolierter E2E-Stack

Ziel: `yarn test:e2e` läuft lokal reproduzierbar, getrennt von Dev und von anderen
Docker-Projekten.

### A1. Dediziertes Compose-Profil

- Neue `docker-compose.e2e.yml` (oder Profil in der bestehenden), eigener Projekt-
  Namespace (`docker compose -p orimora-e2e`), Wegwerf-Volumes/`tmpfs`:
    - `postgres` auf **freiem** Host-Port (z. B. `:55433`), eigene DB `orimora_e2e`.
    - `redis` auf freiem Port (z. B. `:63799`).
    - `mailpit` auf freien Ports: SMTP z. B. `:11025`, Web/API z. B. `:18025`.
- Keine Kollision mit `:5433`/`:6379`/`:9025`/`:1026`/`:8025` der laufenden Projekte.

### A2. E2E-Env

- `.env.e2e` (nicht committet außer `.env.e2e.example`): App zeigt auf die A1-Dienste,
  inkl. `SMTP_HOST`/`SMTP_PORT` → E2E-Mailpit, plus `MAILPIT_API_URL`/`E2E_BASE_URL`
  für die Tests. `helpers/auth.ts` so anpassen, dass die Mailpit-URL aus Env kommt
  (statt hartem `:9025`).

### A3. Orchestrierungs-Skript

- `scripts/e2e-local.mjs` (oder Make/yarn-Target `test:e2e:local`):
    1. Stack hoch (`-p orimora-e2e`), auf Health warten.
    2. Migrationen (`node run-migrations.mjs`) gegen `orimora_e2e`.
    3. `yarn build` → adapter-node auf `:4000` mit `.env.e2e` starten (wie CI, **nicht**
       `yarn dev`); alternativ `webServer` in `playwright.config.ts` für den
       E2E-Modus auf den Build-Befehl umstellen.
    4. `playwright test`.
    5. Teardown (Stack runter, Volumes weg) — auch bei Fehler (`finally`).

### A4. Spec-Härtung (Rest-TA-11)

Sobald lauffähig + verifizierbar:

- `documents.spec.ts:54` (load-bearing beforeAll-Wait) → event-basiert: auf die
  Autosave-Response **oder** den `saveStatus='saved'`-Indikator warten statt
  `waitForTimeout(1500)`. (Endpoint/Indikator beim echten Lauf bestätigen.)
- Fragile Text-/Regex-Selektoren (`collections.spec.ts:32` `text=/collections/i`,
  `editor.spec.ts:59`, `documents.spec.ts:37`, `groups.spec.ts:149`) →
  **stabile `data-testid`** in den Komponenten + Specs darauf umstellen.
- „Skip bei leerem Workspace"-Pfade durch deterministisches Seeding ersetzen, damit
  grün nicht „0 Coverage" bedeutet.
- (Bereits erledigt, korrekt-by-construction: redundante Debounce-Sleeps in
  `documents.spec.ts:34` + `editor.spec.ts:75` entfernt.)

### A5. TA-09 — Gating

- Nach Härtung **mind. eine Feature-Spec** (z. B. `documents.create`/`editor.basic`)
  als `@smoke` taggen, damit der CI-Smoke-Lauf sie mitnimmt. Schrittweise mehr.

---

## Workstream B — Deploybare Dev-Instanz

Ziel: `dev` läuft als eigene Instanz, sodass man `dev` **vor** dem `main`-Deploy
real verifizieren kann (heute ungetestet).

### B1. Coolify Dev-App

- Eigene Coolify-App/Environment für den `dev`-Branch (Webhook-Deploy aus `dev`),
  eigene DB/Redis-Ressourcen, eigene Domain (z. B. `dev.orimora.com` bzw.
  Subdomain/Path), getrennt vom Prod-Deploy.
- Konsistent mit den bestehenden Coolify-Regeln (Build-Pack `dockercompose`,
  `networks: coolify`, Required Vars, fail-closed `docker-entrypoint.sh`).
  Referenz: Coolify-Abschnitt in `CLAUDE.md` + Memory-Notizen.

### B2. Deploy-Smoke gegen die Dev-Instanz

- Die gehärtete `@smoke`-Spec(s) optional zusätzlich gegen die **deployte**
  Dev-Instanz fahren (`E2E_BASE_URL=https://dev.orimora.com`) — als Post-Deploy-Gate,
  bevor `dev:main` gepusht wird. (Read-only/idempotente Smokes; kein destruktiver
  Seed gegen eine echte Instanz.)

### B3. Verhältnis A↔B

- **A** (lokaler isolierter Stack) = schnelle, vollständige E2E-Suite im Dev-Loop +
  CI.
- **B** (deployte Dev-Instanz) = realer Deploy-/Infra-Smoke vor `main`.
- Dieselben gehärteten Specs, zwei `E2E_BASE_URL`-Ziele. Erst A (macht die Specs
  überhaupt zuverlässig), dann B.

---

## Offene Entscheidungen

1. **Scope-Reihenfolge:** Erst A komplett (lokaler Stack + Härtung + 1 `@smoke`),
   dann B? (Empfehlung: ja — A ist Voraussetzung für sinnvolles B.)
2. **Freie Ports** für A1 bestätigen (Vorschläge oben sind nur Platzhalter).
3. **Dev-Domain/Isolation** für B1 (Subdomain vs. Path; eigene DB-Größe).
4. **Destruktive Seeds gegen Dev-Instanz** in B2 — vermutlich nein, nur read-only
   Smokes. Bestätigen.

## Akzeptanzkriterien

- [ ] `yarn test:e2e:local` fährt einen isolierten Stack hoch, alle Specs grün,
      Teardown sauber, **null** Berührung von Dev-DB oder Fremdprojekten.
- [ ] Keine festen `waitForTimeout` mehr in den E2E-Specs; stabile `data-testid`
      statt Text-/Regex-Selektoren.
- [ ] Mind. eine Feature-Spec als `@smoke` in CI (TA-09).
- [ ] (B) `dev`-Branch deployt auf eine eigene Instanz; `@smoke` läuft als
      Post-Deploy-Gate gegen sie.
