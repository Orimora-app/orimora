# Zu Orimora beitragen

> 🇩🇪 Deutsch · [🇬🇧 English](CONTRIBUTING.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

Danke für dein Interesse an einem Beitrag. Dieser Leitfaden erklärt Setup,
Branching/Release und die rechtlichen Grundlagen (Sign-off + Lizenzierung).

- **Verhalten:** Mit deiner Teilnahme stimmst du unserem [Code of Conduct](CODE_OF_CONDUCT.md) zu.
- **Security:** Sicherheitsprobleme **nie** öffentlich melden — siehe [SECURITY.md](SECURITY.md).
- **Hilfe / Fragen:** siehe [SUPPORT.md](SUPPORT.md).
- **Reifegrad der Features:** [ROADMAP.md](ROADMAP.md) und [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Erste Schritte

```bash
# Voraussetzungen: Node.js LTS (22/24), yarn (nicht npm), Docker (für Postgres + Redis)
git clone https://github.com/orimora-app/orimora.git
cd orimora
yarn install
cp .env.example .env          # mindestens SESSION_SECRET, MAGIC_LINK_SECRET, DATABASE_URL, REDIS_URL setzen
docker compose up -d          # lokales Postgres + Redis + Mailpit
yarn db:migrate
yarn dev
```

Vor einem PR müssen dieselben Gates wie in der CI lokal grün sein:

```bash
yarn run check     # svelte-check / Typecheck (strict, kein `any`)
yarn lint          # oxlint + prettier --check + Migrations-/Env-/OpenAPI-Lints
yarn test          # vitest (Unit + Integration)
```

Die Projektkonventionen (Code-Sprache Englisch, Svelte 5 Runes, Drizzle, i18n via
Paraglide, Zwei-Ebenen-Autorisierung, handgeschriebene Migrationen, …) stehen in
den verschachtelten `CLAUDE.md`-Dateien — lies die für den Bereich, den du anfasst.

## Bevor du einen Pull Request öffnest

Bei einem Tippfehler, einem kaputten Link oder einer kleinen Doku-Korrektur:
schick den PR einfach.

Bei allem anderen — Feature, Refactoring, neue Abhängigkeit, geändertes
Verhalten — **öffne bitte zuerst ein Issue**, damit wir uns über die Richtung
einigen. Das Projekt wird von einem sehr kleinen Team gepflegt, das eine recht
genaue Vorstellung davon hat, wohin es geht. Ein unangekündigter PR kann deshalb
abgelehnt werden, auch wenn der Code gut ist. Ein Issue kostet dich zehn Minuten,
ein abgelehnter Pull Request ein Wochenende.

Issues mit dem Label `accepted` sind abgestimmt und frei zum Übernehmen.
`good first issue` und `help wanted` sind die besten Einstiege.

## Beiträge & Lizenz (DCO)

Externe Beiträge sind willkommen. Orimora (die App, dieses Repository) steht unter
**AGPL-3.0-or-later**; die Plugins und Clients liegen in eigenen Repositories und
stehen unter **MIT**
([Obsidian-Plugin](https://github.com/Orimora-app/orimora-obsidian-plugin),
[n8n-Node](https://github.com/Orimora-app/n8n-nodes-orimora),
[WordPress-Importer](https://github.com/Orimora-app/orimora-wordpress-importer),
[Kirby-Importer](https://github.com/Orimora-app/orimora-kirby-importer)) — dein
Beitrag wird unter der Lizenz des Repositories veröffentlicht, das du änderst.

Statt eines schweren CLA nutzen wir das **Developer Certificate of Origin (DCO)**:
Jeder Commit braucht eine `Signed-off-by`-Zeile, mit der du bestätigst, dass du
das Recht hast, den Code beizutragen (Text: <https://developercertificate.org/>).
Das geht automatisch:

```bash
git commit -s -m "feat: ..."   # fügt "Signed-off-by: Name <mail>" aus git config user.* hinzu
```

Ein Check prüft den Sign-off in jedem Pull Request; er muss vor dem Merge grün sein.
Fehlenden Sign-off nachtragen: `git rebase --signoff dev`.

## Branching-Modell

```
main ─────────────────●────────●────────●──── stabil, tagged releases
                     ↑        ↑        ↑
dev ──●──●──●──●──●──┘──●──●──┘──●──●──┘──── aktive Entwicklung
      ↑  ↑     ↑
      feature/  fix/  chore/ ──────────────── kurzlebige Branches
```

| Branch           | Zweck                                                    | Regeln                                                                     |
| ---------------- | -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `main`           | Stabile, releasbare Version. Jeder Commit wird deployt.  | Nur Maintainer: wird per Fast-Forward auf `dev` gezogen. Keine PRs dagegen |
| `dev`            | Aktive Entwicklung. Hier landen alle Features und Fixes. | Ziel jedes PRs. CI und Sign-off-Check müssen grün sein                     |
| `feature/<name>` | Neues Feature                                            | Von `dev` abzweigen, PR nach `dev`                                         |
| `fix/<name>`     | Bugfix                                                   | Von `dev` abzweigen, PR nach `dev`                                         |
| `chore/<name>`   | Tooling, Dependencies                                    | Von `dev` abzweigen, PR nach `dev`                                         |

### Workflow

1. **Feature entwickeln:** `git checkout -b feature/my-feature dev`
2. **Atomare Commits** ([Conventional Commits](https://www.conventionalcommits.org/)): `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:` — und **mit Sign-off** (`-s`).
3. **PR nach `dev`** — CI muss grün sein (Lint, Typen, Tests, Build, Security-
   und Lizenz-Checks, Sign-off).
4. **Ein Maintainer merged** per Rebase oder Squash, nie mit Merge-Commit. Die
   Historie bleibt linear, weil das Release-Werkzeug sie Commit für Commit liest.
5. **Release:** Ein Maintainer zieht `main` per Fast-Forward auf `dev`, siehe unten.

Maintainer dürfen kleine Fixes (Typos, Config) direkt auf `dev` committen.

## Versionierung (SemVer)

Format `vMAJOR.MINOR.PATCH`. **MAJOR** = Breaking API / nicht rückwärtskompatible
Daten-Migration · **MINOR** = neue (kompatible) Features · **PATCH** = Bug-/
Security-Fixes. Orimora startet bei **`v0.1.0`** (Beta) — die `0.x`-Reihe
signalisiert, dass sich die API noch ändern kann; die erste produktive externe
Instanz hebt auf `v1.0.0`. Reifegrade je Feature: [ROADMAP.md](ROADMAP.md).

### Release-Prozess

Releases laufen automatisch über [release-please](https://github.com/googleapis/release-please).
Niemand erhöht die Version oder bearbeitet `CHANGELOG.md` von Hand — beides
entsteht aus den Commit-Messages. Deshalb zählt der Conventional-Commit-Typ
(`feat:` und `fix:` landen im Changelog).

1. Ein Maintainer zieht `main` per Fast-Forward auf `dev`. Das deployt die
   gehostete Instanz.
2. release-please öffnet (oder aktualisiert) einen Release-PR mit Versionssprung
   und Changelog.
3. Der Merge dieses PRs erzeugt Tag und GitHub-Release; `release.yml` baut danach
   das Multi-Arch-Docker-Image, scannt es und schiebt es nach GHCR.

## CI/CD

| Event                    | Workflow             | Was läuft                                                                                        |
| ------------------------ | -------------------- | ------------------------------------------------------------------------------------------------ |
| Push/PR auf `dev`/`main` | `ci.yml`             | Lint, Typecheck, Unit-Tests (+ Postgres/Redis), Build, Docker-Dry-Run, Security- + Lizenz-Checks |
| Pull Request             | `dco.yml`            | jeder Commit trägt eine `Signed-off-by`-Zeile                                                    |
| Push auf `main`          | `release-please.yml` | öffnet oder aktualisiert den Release-PR; taggt das Release nach dessen Merge                     |
| Release-Tag `v*`         | `release.yml`        | Multi-Arch-Docker-Build, Image-Scan, Push zu GHCR                                                |

## Labels, Triage und Review

Wie Issues und Pull Requests gelabelt und priorisiert werden, steht in
[`.github/TRIAGE.md`](.github/TRIAGE.md) (englisch). Reviews werden automatisch
über [`CODEOWNERS`](.github/CODEOWNERS) angefordert.

Danke für deinen Beitrag zu Orimora.
