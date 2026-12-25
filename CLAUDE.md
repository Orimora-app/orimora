# Orimora — Projekt- & Arbeitsregeln

> Aus den Cursor-Regelwerken (`.cursor/rules/*.mdc`) übersetzt. Diese Datei bündelt
> alle **immer geltenden** und **dateiweiten** Regeln. Verzeichnis-spezifische Regeln
> liegen als verschachtelte `CLAUDE.md` und werden geladen, sobald du dort arbeitest:
>
> | Bereich                                | Datei                                    |
> | -------------------------------------- | ---------------------------------------- |
> | **Autorisierung (Capabilities/ACL)**   | `src/lib/server/policies/CLAUDE.md`      |
> | Server-Core (Config & Crypto)          | `src/lib/server/CLAUDE.md`               |
> | Service-Schicht (Geschäftslogik)       | `src/lib/server/services/CLAUDE.md`      |
> | Datenbank (Drizzle/PostgreSQL)         | `src/lib/server/db/CLAUDE.md`            |
> | Repositories (Write-Punkt pro Tabelle) | `src/lib/server/repositories/CLAUDE.md`  |
> | SvelteKit Server Routes                | `src/routes/CLAUDE.md`                   |
> | API-Design                             | `src/routes/api/CLAUDE.md`               |
> | Logging / Metriken / Error-Tracking    | `src/lib/server/observability/CLAUDE.md` |
> | AI-Provider & SSRF-Outbound            | `src/lib/server/ai/CLAUDE.md`            |
> | Hintergrund-Jobs (BullMQ)              | `src/lib/server/queues/CLAUDE.md`        |
> | Echtzeit-Kollaboration (Yjs)           | `src/lib/server/collaboration/CLAUDE.md` |
> | E-Mail                                 | `src/lib/server/email/CLAUDE.md`         |
> | Editor (TipTap/ProseMirror)            | `src/lib/editor/CLAUDE.md`               |
> | Gamification                           | `src/lib/gamification/CLAUDE.md`         |
> | Obsidian-Plugin                        | `obsidian/CLAUDE.md`                     |

---

## Projekt: Orimora (team knowledge base)

### Stack

- **Framework:** SvelteKit + Svelte 5 (Runes) + adapter-node
- **Runtime:** Node.js LTS (22/24), **kein Bun**
- **Paketmanager:** yarn (nie npm)
- **DB:** PostgreSQL 18 via Drizzle ORM (postgres.js driver)
- **Cache/Sessions:** Redis (ioredis)
- **Editor:** TipTap (ProseMirror-Wrapper) mit Svelte-Integration
- **Collaboration:** Yjs + Hocuspocus
- **Styling:** CSS Custom Properties + Svelte Scoped Styles (kein CSS-in-JS)
- **Auth:** Cookie-Sessions (HTTP-only) + arctic (OAuth)
- **Jobs:** BullMQ + Redis
- **Testing:** Vitest + Playwright (E2E)
- **Linting:** oxlint + Prettier

### Architektur

- SvelteKit full-stack: Server Routes **sind** die API
- Monolith (kein Microservice-Split)
- End-to-end TypeScript (keine andere Sprache)
- Featureplan: intern (`internal/PROJECT_PLAN.md`); öffentliche Reife-Karte siehe `ROADMAP.md`

### Konventionen

- Sprache im Code: Englisch (Variablen, Kommentare, Commits)
- Sprache in UI: i18n-fähig (Deutsch + Englisch)
- Einrückung: 1 Tab
- Alle neuen Features brauchen Tests
- Kein `console.log` in Produktionscode – strukturiertes Logging

### Reasoning-Hinweis

Wenn eine Aufgabe tiefes Reasoning erfordert (Architektur-Entscheidung, nicht-triviales
Debugging, Security-relevante Logik, Trade-off-Analyse), den User **aktiv informieren**:
„Diese Aufgabe erfordert tieferes Nachdenken." Nicht stillschweigend weitermachen.

---

## Git & Versionierung

### Commit Messages – Conventional Commits

`feat:` `fix:` `refactor:` `test:` `docs:` `chore:`. Breaking Changes mit `feat!:` +
`BREAKING CHANGE:`-Footer.

### Branch-Namen

`feature/<...>`, `fix/<...>`, `chore/<...>`, `refactor/<...>`.

### Workflow (wichtig)

1. Alle Entwicklung auf `dev` – **niemals** direkt auf `main` committen.
2. Atomare Commits auf `dev` (eine Änderung pro Commit).
3. Push immer auf `dev`: `git push origin dev`.
4. `main` wird **ausschließlich** via `git push origin dev:main` aktualisiert – erst nachdem
   `dev` **linear auf `origin/main` rebased** wurde. **Rebase, kein Merge** (TD-6):
   release-please committet selbst auf `main` (Release-Commits); ein `git merge origin/main`
   erzeugt dann einen nicht-konventionellen Merge-Commit, an dem release-please erstickt
   (parst 0 Commits → kein Release). Rebase hält die History linear:
    ```bash
    git fetch origin
    git rebase origin/main                 # dev linear auf main aufsetzen (KEIN Merge-Commit)
    git push --force-with-lease origin dev # dev nach Rebase neu schreiben (dev ist Solo-Branch)
    git push origin dev:main               # main fast-forward auf dev (linear)
    ```
5. Vor jedem `dev:main`-Push: `git log --oneline origin/main..origin/dev` zeigt Commits,
   `git log --oneline origin/dev..origin/main` ist leer (kein non-fast-forward).
6. **Keine** Force-Pushes auf `main` – niemals. `--force-with-lease` ist **nur** für den
   Rebase von `dev` erlaubt (Solo-Branch), nie für `main`.

### Versionierung (SemVer)

MAJOR = Breaking API, MINOR = neue Features (kompatibel), PATCH = Bugfix.
Version in `package.json`, Release-Tag `v1.2.3`.

### Was NICHT committet wird

`.env` (nur `.env.example` mit leeren Werten), `node_modules/`, `build/`, `.svelte-kit/`,
`console.log`-Reste, auskommentierter Code, generierte Dateien (außer Migrationen).

---

## CI/CD & Automatisierung

### Pre-Commit (Husky + lint-staged) – blockiert bei Fehler

1. **oxlint** auf geänderte `.ts`/`.svelte`
2. **Prettier** Format-Check
3. **svelte-check** (TypeScript) auf geänderte `.svelte`
4. **Vitest related** – nur betroffene Tests

### GitHub Actions – Pull Request (alle Jobs müssen grün sein)

`lint` (oxlint + prettier --check + svelte-check), `typecheck` (tsc --noEmit strict),
`test-unit` (vitest --coverage), `test-e2e` (playwright), `security` (yarn audit:check), `build` (vite build).

### GitHub Actions – Main

Merge in `main` → `test-full` + `build` (+ optional Deploy zu Staging).

### Wöchentlicher Cron (Mo 06:00 UTC)

`dependency-audit`, `outdated-check` (Issue bei kritisch), `license-check`.

### Test-Pyramid

~60% Unit (Services, Utils, Validierung) · ~30% Integration (API + DB) · ~10% E2E
(kritische User-Flows).

---

## Codequalitäts-Gates

### Gate 1 – Vor jedem Commit (automatisch)

oxlint (keine Errors), Prettier, TypeScript kompiliert (`strict: true`), betroffene Tests grün.

### Gate 2 – Vor jedem Merge (CI)

- **Alle** Unit + Integration Tests grün
- Coverage-Gate grün: erzwungen wird ein **Baseline-Ratchet** (aktueller Floor in
  `vitest.config.ts`, Quelle der Wahrheit), der pro Quality-Sprint um ≥2pp Richtung
  Ziel **≥80 % `#lib/server/` · ≥60 % `#lib/`** klettert. Der Floor darf bei Merge
  nie sinken (jede Datei, die ihn unterschreitet, blockt CI). Die 80/60 sind das
  **Ziel**, nicht der heute erzwungene Wert — siehe `TODO(coverage)` in der Config.
- `yarn audit:check` grün — keine unbewerteten `moderate`+-Advisories (bewertete Ausnahmen mit
  Begründung und Ablaufdatum in `scripts/audit-exceptions.json`)
- **Architektur-Gates grün (`yarn lint`, alle blockierend):**
    - `lint:repo-boundary` (`scripts/check-repo-boundary.mjs`) — DB-Writes auf bewachte
      Tabellen (`users`, `teams`, `notifications`, `apiKeys`) nur im jeweiligen Repository
      (`src/lib/server/repositories/`). Details: `src/lib/server/repositories/CLAUDE.md`.
    - `lint:layering` (`scripts/check-no-db-in-routes.mjs`) — kein direkter DB-Write in
      `src/routes/**` (Transport-Schicht bleibt DB-frei).
    - `lint:soft-delete` (`scripts/check-soft-delete-readers.mjs`) — kein ungefilterter
      Dokument-Reader (Soft-Delete-`deletedAt`-Filter erzwungen; versionierte Allow-Liste).
    - `lint:api-key-boundary` (`scripts/check-api-key-boundary.mjs`) — API-Keys werden nur über
      `services/api-key-management.ts` angelegt, widerrufen oder geändert, und was ein Key
      erreicht, beantwortet nur `services/api-key-reach.ts`; die rohen Funktionen darunter
      dürfen sonst niemand importieren. Details:
      `src/lib/server/policies/CLAUDE.md` („API-Key-Scope").
    - `lint:audit-swallow` (`scripts/check-audit-swallow.mjs`) — kein Audit-Schreibvorgang
      schluckt seinen Fehler selbst (`.catch()`, eigenes `try/catch`, nicht abgewartet).
      Best-effort läuft über `auditBestEffort` (`services/audit.ts`), das den Fehler zählt
      (Metrik + Hinweis auf der Admin-Audit-Seite). Details:
      `src/lib/server/observability/CLAUDE.md`.
    - `lint:file-size` (`scripts/check-file-size.mjs`) — Monolithen-Budget: neue Dateien
      über 500 Zeilen blocken; Bestandssünder sind in `scripts/file-size-baseline.json`
      eingefroren (Ratchet, dürfen nur schrumpfen). Nach Refactor `--write` neu seeden.
- `yarn licenses:check` grün – `scripts/check-licenses.mjs` prüft **alle** npm-Ökosysteme (App,
  obsidian, kirby, docs, marketing, n8n-node) gegen die AGPL-kompatible Allow-List. Nicht
  permissive/inkompatible Lizenzen (GPL-2.0-only, SSPL, „Custom/UNKNOWN") blocken den Build;
  enge, dokumentierte Ausnahmen stehen im Script (z. B. EPL-2.0/LGPL nur in docs/marketing).
- Build erfolgreich (`vite build`), keine neuen `any`, svelte-check ohne Errors

### Gate 3 – Pro Phase

E2E für neue Flows · Lighthouse-Performance ≥90 · Bundle-Size-Check · a11y (axe-core).

### Gate 4 – Pro Release

Voller E2E-Lauf · manueller Smoke-Test (Auth → Dokument → Suche → Tags) · `yarn audit`
clean (`moderate+`) · `yarn licenses:notice` → `THIRD_PARTY_NOTICES.md` (committet + CI-Artefakt) ·
CHANGELOG.md · Version + git tag.

### KI-Review-Checkliste (bei jedem Feature, vor Merge)

- [ ] Keine ungenutzten Variablen/Imports, kein toter/auskommentierter Code
- [ ] Fehlerbehandlung: kein stilles Schlucken
- [ ] Edge Cases: null, leere Eingaben, fehlende Rechte
- [ ] Kein `console.log` in Produktion, keine Magic Numbers
- [ ] Keine n+1 Queries, kein ungefilterter User-Input in DOM/SQL
- [ ] Keine exponierten Secrets · Tests vorhanden oder Abwesenheit begründet
- [ ] a11y: Keyboard-Navigation, ARIA wo nötig
- [ ] **Responsive auf 375px getestet** · Touch-Targets ≥44×44px
- [ ] Kein `overflow:hidden`, das Mobile-Inhalte verbirgt · Modals/Dropdowns mobil bedienbar

---

## Security

### Autorisierung — die #1-Bugquelle (siehe `src/lib/server/policies/CLAUDE.md`)

Broken Access Control / IDOR war die größte Findings-Klasse im Audit. Pflicht:

- **Zwei Ebenen, immer beide:** Capability (`can(user, cap)`) **und** Resource-Permission auf
  _dieser_ Ressource. Capability allein = IDOR; Resource-Check allein = Rechte-Eskalation.
- **Jeder lesende UND listende Pfad filtert über die Policy, nie nur über die ID.** Listen
  filtern im SQL-`WHERE` (Access-Predicate), nicht nachträglich im Code.
- Zugriff über die Services in `services/access-control.ts` (`assertResourceAccess`,
  `assertDocumentReadable`, `buildDocumentReadAccessPredicate`), nicht roh `can()` mit
  selbstgebauten Permissions. Fail-closed.

### Auth & Sessions

HTTP-only/Secure/SameSite=Lax Cookies · Token via `crypto.randomBytes` · JWT nur für
API-Keys/Service-to-Service (nie Browser-Sessions) · Session-Rotation bei Login &
Privilege-Escalation · Timeout konfigurierbar (Default 30 T, idle 7 T).

### Input-Validierung

**Jeder** User-Input via Zod (Client UND Server) · kein `innerHTML` (→ `textContent`/
DOMPurify) · SQL nur über Drizzle/parametrisiert · kein `eval()`/`new Function()` ·
File-Uploads: MIME validieren, Größenlimit, kein Pfad-Traversal · große Felder (Dokument-
`content`/`text`) **am Schema** in Größe/Tiefe begrenzen, nicht erst im Handler (Audit M-2).

### SSRF — ausgehende Requests

Jeder ausgehende HTTP-Request gegen eine (potenziell user-konfigurierbare) URL läuft über den
SSRF-sicheren Pfad (`safeOutboundFetch`), **nie** ein bares `fetch()` nach dem Validieren
(TOCTOU/DNS-Rebinding, Audit M-3). AI/Image-Provider: siehe `src/lib/server/ai/CLAUDE.md`.

### Secrets

Nie im Code – ausnahmslos `.env` (in `.gitignore`) · `.env.example` mit allen Keys ohne
Werte · Zugriff über typisierte Config-Klasse, nie `process.env.XY` direkt.

### API-Sicherheit

CSRF-Token für mutierende Browser-Requests · Rate Limiting (Auth 5/min, API 100/min,
Global 1000/min) · CSP `script-src self`, keine inline scripts · CORS nur eigene
Domain(s) · Header: X-Content-Type-Options, X-Frame-Options, Referrer-Policy.

### Webhooks

Ausgehend HMAC-SHA256 signiert · eingehend timing-safe verifiziert
(`crypto.timingSafeEqual`) · Webhook-Secrets nie loggen.

### Security-Audits

- **CI (jeder PR):** `yarn audit:check` (`scripts/check-audit.mjs`) blockiert bei jedem
  `moderate`+-Advisory ohne Ausnahme. Ausnahmen stehen in `scripts/audit-exceptions.json`, jeweils
  mit Begründung und Ablaufdatum; abgelaufene oder nicht mehr gemeldete Einträge blocken ebenfalls.
- **Wöchentlicher Cron:** `yarn audit:check` + `yarn outdated` → Issue bei Findings.
- **Manuell (pro Phase / 4–6 Wochen):** OWASP Top 10 durchgehen (Injection, Broken Auth,
  Sensitive Data, XXE/Deserialization, Broken Access Control/IDOR, Misconfiguration, XSS,
  Insecure Dependencies, Logging ohne Secrets/PII, SSRF).
- **Bei Security-Änderungen:** PR mit `security:` Label, zweiter Review-Durchlauf;
  Auth/Sessions/Permissions/Crypto → extra Prüfung.

#### Audit-Format (`audit/`)

Audits werden als dt. datiertes Dokument in `audit/` festgehalten (z. B.
`2026-05-28-code-quality-security-audit.md`). Gelebtes Format, an dem sich neue Audits
orientieren: Severity-Taxonomie **HIGH / MEDIUM / LOW / INFORMATIONAL**, jeweils mit
stabiler Finding-ID (`H-1`, `M-3`, `L-7` …), Remediation-Status, empfohlener Reihenfolge und
Modell-Triage (Sonnet/Opus, konsistent mit der Modell-Strategie oben). Findings werden im Code
über ihre ID referenziert (`F-02-013`, `M-3`) — diese IDs beim Fixen erhalten.

> Für XL/sicherheitskritische Features: erst Design- + Threat-Model-Doc, dann Code (Sign-off abwarten).

---

## Datenschutz / DSGVO & PII

Orimora ist ein EU-Produkt mit Personen- und Inhaltsdaten — Datenschutz ist eine harte
Anforderung, kein Nice-to-have.

- **Kein PII/Secret im Logger.** Der `logger` redigiert **nicht** (anders als der
  Error-Tracker). Niemals Roh-E-Mail, Tokens, Passwörter, Session-IDs, Provider-Keys oder
  Dokumentinhalte in den Log-Context — IDs/Hashes statt Klartext (Audit M-7).
  Details: `src/lib/server/observability/CLAUDE.md`.
- **Secrets blast-radius-getrennt.** Tokens werden gehasht at rest mit _dedizierten_
  HMAC-Secrets (`config.ts`: `magicLinkSecret`, `apiKeySecret`, `scimTokenSecret`,
  `emailChangeSecret`, `accountDeletionSecret`). Kein Token im Klartext speichern/loggen.
  Config-Zugriff nur über `config.ts` (`requireInProd`), nie `process.env.*` direkt.
- **Recht auf Löschung.** Account-/Daten-Löschung ist ein expliziter Pfad
  (`services/account-deletion.ts`), nicht nur Soft-Delete. Soft-Delete (`deletedAt`) ist
  Papierkorb/Retention; echte Erasure entfernt bzw. anonymisiert PII. Beim Hinzufügen neuer
  personenbezogener Felder die Lösch-/Export-Pfade mitziehen.
- **Datenminimierung.** Nur erheben/speichern, was gebraucht wird; PII nicht in Job-Payloads
  (Redis), Caches, Webhook-Bodies oder externen Exporten streuen, ohne dass es nötig ist.

---

## Internationalisierung (Paraglide)

Alle nutzersichtbaren Texte sind i18n — EN + DE. Quelle der Wahrheit: `src/lib/i18n-config.ts`
(`SUPPORTED_LOCALES`, `DEFAULT_LOCALE = 'en'`), Messages in `messages/<locale>.json`,
kompiliert nach `src/lib/paraglide/` (generiert — **nie** von Hand editieren).

- **Keine hardcodierten UI-Strings.** Jeder sichtbare Text läuft über eine Message:
  `import * as m from '#lib/paraglide/messages'` → `m.error_go_home()`,
  parametrisiert `m.error_page_title({ code })`.
- **Message-Keys:** sprechend, `snake_case`, nach Feature gruppiert (`error_*`, `settings_*`).
  Neuer Text → Key in **`messages/en.json` und `messages/de.json`** (beide Sprachen
  vollständig), dann `npx @inlang/paraglide-js compile`. Ein fehlender Key in einer Sprache ist
  ein Fehler, kein Fallback.
- **Neue Sprache:** Schritte stehen im Header von `src/lib/i18n-config.ts` (Locale +
  Label dort, `messages/<code>.json` aus `en.json`, `project.inlang/settings.json`, compile).
- **E-Mails** lokalisieren nach Empfänger-Sprache, nicht nach Absender-Request-Locale
  (`server/email/translations.ts`).
- Locale-Cookie: `LOCALE_COOKIE_NAME` / `LOCALE_COOKIE_OPTIONS` (bewusst nicht httpOnly).

---

## Logging & Observability (Kurzfassung — Details: `observability/CLAUDE.md`)

Kein `console.*` in Produktionscode → `logger` aus `#lib/server/logger.ts` (bzw. isomorph
`#lib/logger`), strukturiert mit Context-Objekt, `Error` als `error`-Feld (nicht in den
String). `correlationId` hängt der Server-Logger automatisch an. Metriken nur über die Helper
in `observability/metrics.ts` (keine hoch-kardinalen Labels). Unerwartete Fehler über den
Error-Tracker (`getErrorTracker().capture`), der vor Versand scrubbt.

---

## TypeScript (alle `*.ts`)

- **Strict:** `strict: true`, kein `any` (→ `unknown` + narrowen), `!` nur mit Kommentar-Begründung.
- **Null:** `??` statt `||`, `?.` konsequent, explizite `null`-Checks (kein Falsy für 0/"").
- **Error Handling:** nie leeres `catch {}`; immer loggen + typisierten Fehler werfen:
    ```typescript
    try {
    	await op();
    } catch (err) {
    	logger.error('Operation failed', { error: err, context });
    	throw new AppError('OPERATION_FAILED', { cause: err });
    }
    ```
- **Funktionen:** ~40 Zeilen Richtwert, Single Responsibility, immer async/await (keine
  `.then()`-Chains), expliziter Rückgabetyp bei Exports.
- **Benennung:** `camelCase` (Vars/Funktionen), `PascalCase` (Typen/Komponenten),
  `SCREAMING_SNAKE_CASE` (Konstanten), Dateien `camelCase.ts` / `PascalCase.svelte`,
  Ordner `kebab-case`.
- **Imports:** absolute via `#lib/`-Alias mit Dateiendung (`#lib/server/config.ts`) · kein Barrel-Export für interne Module · `import type`.
- **Kein toter Code:** keine auskommentierten Blöcke, keine unbenutzten Imports, keine Magic Numbers.

---

## Svelte 5 (alle `*.svelte`)

- **Runes-only:** `$state`, `$derived` (Ausdruck; `$derived.by` für komplex), `$props`,
  `onclick={...}` statt `on:click`, `{#snippet}`+`{@render}` statt `<slot>`, Klassen via
  clsx-Arrays statt `class:`-Direktive.
- **Reactivity:** `$state` nur für UI-relevante Werte · `$state.raw` für große, nur
  reassignte Objekte (API-Responses) · `$effect` ist Escape-Hatch (vermeiden wo `$derived`
  reicht) · keinen State in `$effect` updaten.
- **Keyed Each:** immer `(item.id)`, nie Index als Key.
- **Styling:** CSS Custom Properties für Theme-Werte · Scoped `<style>` (kein `:global`
  außer Library-Overrides) · Kind-Styling über `--custom-property`-Props.
- **Context statt globaler Stores:** `createContext` für übergreifenden State, Reactive
  Classes mit `$state`-Feldern.
- **Komponenten-Reihenfolge:** Imports → `$props` → `$state` → `$derived` → Funktionen →
  `$effect` (nur wenn nötig) → Template → scoped `<style>`.

---

## Modernes CSS (alle `*.svelte` / `*.css`) — kein Tailwind, kein CSS-in-JS

- **Grundprinzip:** Svelte Scoped Styles · globale Tokens in `src/lib/styles/tokens.css` ·
  nur native CSS (kein Sass/Less/PostCSS).
- **Cascade Layers:** `@layer reset, tokens, base, components, overrides;` (overrides gewinnen).
- **Design Tokens:** Farben/Spacing/Typo/Radii/Schatten als CSS Custom Properties; Farb-
  Varianten via `color-mix()`; Spacing im 4px-Raster; Typo fluid via `clamp()`. Dark Mode
  über `[data-theme="dark"]`.
- **Moderne Selektoren:** `:has()`, `:where()` (spezifitäts-neutral), `:is()`.
- **Container Queries** statt Media Queries wo möglich (`container-type: inline-size`).
- **Layout:** Grid + Subgrid · fluid Spacing/Typo via `clamp()`.
- **Konventionen:** nur `var(--token)` (keine Hardcoded-Werte) · Kontrast ≥4.5:1 (AA) /
  ≥3:1 große Schrift · `prefers-reduced-motion` respektieren · `prefers-color-scheme` als
  Fallback · Touch-Targets ≥44×44px · `:focus-visible` statt `:focus` · Logical Properties
  (`margin-inline`, `padding-block`).

---

## Responsive-First (Mobile-First) — nicht verhandelbar

Jedes neue UI-Feature muss auf **375px** funktionieren. Kein Feature ist fertig, wenn es
nur auf Desktop getestet wurde.

- **Breakpoints (min-width, Mobile = Default):** `sm` ≥480px · `md` ≥768px (Sidebar
  erscheint) · `lg` ≥1024px.
- **App-Shell:** Mobile single-column, Sidebar als **Drawer** (Overlay von links,
  Hamburger <768px, `position:fixed` + z-index, Backdrop, `body` `overflow:hidden` wenn
  offen, Schließen via Backdrop/Escape/Nav-Link). `isMobile` reaktiv über `matchMedia`
  (kein `innerWidth`-Polling).
- **Touch-Targets:** alle tippbaren Elemente ≥44×44px (WCAG 2.5.5), ggf. via Padding.
- **Viewport:** `<meta viewport ... viewport-fit=cover>` in `app.html`; Notch via
  `env(safe-area-inset-*)`.
- **Editor mobil:** Floating-Toolbar → sticky bei kleinem Viewport (Bubble-Menu ersetzen);
  Toolbar horizontal scrollbar; `100dvh` statt `100vh` (iOS-Keyboard).
- **Tabellen/Modals:** Tabellen in `overflow-x:auto`-Wrapper; Modals mobil als Bottom-Sheet/
  Fullscreen.
- **Verboten:** fixe Pixel-Width ohne `@media`-Fallback · `body{overflow:hidden}` ohne
  Begründung · `position:fixed` ohne z-index + Mobile-Handling · `100vh` ohne `100dvh`.
- **Definition of Done:** sichtbar/bedienbar auf 375 / 768 / 1280px, kein horizontaler
  Scroll, Touch-Targets ≥44px, kein abschneidendes `overflow:hidden`, Modals/Drawers mobil
  als Bottom-Sheet/Fullscreen.

---

## Testing (Vitest + Playwright) — alle `*.test.ts`

- **Framework:** Vitest (Unit/Integration), Playwright (E2E). Testdateien neben Quellcode
  (`foo.ts` → `foo.test.ts`).
- **Struktur:** Arrange–Act–Assert. `describe` = Modul/Funktion, `it` = `should <Verhalten>`
  (Englisch).
- **Was testen:** Pflicht = Auth, Permissions, DB-Commands, API-Endpunkte; Soll = Utils,
  Validierung, Editor-Transformer; Optional = reine UI (E2E deckt ab).
- **Edge Cases explizit:** null/undefined, leere Arrays/Strings, fehlende Rechte (403),
  Idempotenz, Grenzwerte.
- **Mocking:** DB via `pg-mem` oder Test-DB mit Rollback · Redis `ioredis-mock` · HTTP
  `vi.fn()`/`msw`. **Keine** internen Implementation-Details mocken.
- **Coverage:** Ziel `#lib/server/` ≥80 % · `#lib/` ≥60 %. Heute erzwungen wird ein
  **Baseline-Ratchet** (realer Floor in `vitest.config.ts`), der pro Sprint +≥2pp
  Richtung Ziel klettert und bei Merge nie sinken darf. Aus der Messung ausgenommen:
  generierte Paraglide-Kataloge, `.svelte` (E2E), `src/server.ts`/`hooks.client.ts`,
  der MCP-Server (eigene Integration-Suite). `src/routes/**` sind dünn (ADR 0003) und
  bleiben ausgenommen; `hooks.server.ts` wird seit TA-02 **mitgemessen**.
- **Wann:** neue Funktion in `#lib/server/` → Unit sofort · neuer API-Endpunkt →
  Integration sofort · E2E pro Phase · Bugfix = erst Failing Test, dann Fix (TDD) ·
  Refactoring = bestehende Tests bleiben grün.
- **Isolation:** Tests unabhängig, DB-Tests Transaktion+Rollback, keine Reihenfolge-
  Abhängigkeit, `beforeEach`/`afterEach` statt `beforeAll`.

---

## Coolify Deployment

- **Build Pack: `dockercompose`** (nie reiner `dockerfile`-Pack) — nur so liefert Coolify
  `${VAR}` als **Runtime**-Variablen statt nur `--build-arg`.
- **Dateistruktur:** `docker-compose.yml` (lokal: PG/Redis/Mailpit) · `docker-compose.yaml`
  (Coolify, nur App) · `docker-compose.prod.yml` (standalone) · `Dockerfile` (Multi-Stage) ·
  `docker-entrypoint.sh` (Migration + Start). `.yaml` ist bewusst so benannt (Coolify-
  Default-Pfad); lokal setzt `.env` `COMPOSE_FILE=docker-compose.yml`.
- **Compose-Regeln:** `networks: coolify` (external) beitreten · **kein** `env_file:` ·
  Required Vars `${VAR:?}`, optionale `${VAR:-default}`, Hardcoded direkt (z. B.
  `NODE_ENV=production`) · Healthcheck definieren.
- **Pitfalls:** ENV-Var-Duplikate aus `${VAR}`-Referenzen prüfen/löschen · DB/Redis-Hostname
  = Coolify-UUID (ändert sich bei Neuanlage → `DATABASE_URL` aktualisieren) · nach
  ENV-Änderung **Force Rebuild** (nicht Restart).
- **Required Vars:** `DATABASE_URL`, `SESSION_SECRET`, `MAGIC_LINK_SECRET`, `APP_URL`,
  `REDIS_URL`.
- **`docker-entrypoint.sh`:** einfach/robust, Migration via `node run-migrations.mjs` (NICHT
  drizzle-kit), **fail-closed** (Migrationsfehler ⇒ Server startet NICHT, `exit $code`; DR-9 zieht
  vorher einen verifizierten Pre-Migration-Snapshot), kein ENV-Sourcing/wait-for-db nötig.
- **Workflow:** `git push main` → Coolify Webhook → Build → Rolling Update. Watch Paths
  setzen (orimora-app: `src/`, `package.json`, `Dockerfile`, `docker-compose.yaml`;
  orimora-docs: `docs/`).
