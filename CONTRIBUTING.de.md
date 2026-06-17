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

## Beiträge & Lizenz (DCO)

Externe Beiträge sind willkommen. Orimora (die App) steht unter
**AGPL-3.0-or-later**, die Plugins/Clients (`obsidian/`, `wordpress/`, `kirby/`,
`packages/n8n-nodes-orimora/`) unter **MIT** — dein Beitrag wird unter der Lizenz
des jeweiligen Bereichs veröffentlicht.

Statt eines schweren CLA nutzen wir das **Developer Certificate of Origin (DCO)**:
Jeder Commit braucht eine `Signed-off-by`-Zeile, mit der du bestätigst, dass du
das Recht hast, den Code beizutragen (Text: <https://developercertificate.org/>).
Das geht automatisch:

```bash
git commit -s -m "feat: ..."   # fügt "Signed-off-by: Name <mail>" aus git config user.* hinzu
```

PRs ohne Sign-off bitten wir vor dem Merge, ihn nachzutragen (`git rebase --signoff`).

## Branching-Modell

```
main ─────────────────●────────●────────●──── stabil, tagged releases
                     ↑        ↑        ↑
dev ──●──●──●──●──●──┘──●──●──┘──●──●──┘──── aktive Entwicklung
      ↑  ↑     ↑
      feature/  fix/  chore/ ──────────────── kurzlebige Branches
```

| Branch           | Zweck                                                    | Schutz                                              |
| ---------------- | -------------------------------------------------------- | --------------------------------------------------- |
| `main`           | Stabile, releasbare Version. Jeder Commit ist deploybar. | Protected: kein direkter Push; nur via PR aus `dev` |
| `dev`            | Aktive Entwicklung. Hier landen alle Features und Fixes. | Protected: PR required, CI muss grün sein           |
| `feature/<name>` | Neues Feature                                            | Von `dev` abzweigen, nach `dev` mergen              |
| `fix/<name>`     | Bugfix                                                   | Von `dev` abzweigen, nach `dev` mergen              |
| `chore/<name>`   | Tooling, Dependencies                                    | Von `dev` abzweigen, nach `dev` mergen              |
| `hotfix/<name>`  | Kritischer Produktions-Fix                               | Von `main` abzweigen, nach `main` UND `dev` mergen  |

### Workflow

1. **Feature entwickeln:** `git checkout -b feature/my-feature dev`
2. **Atomare Commits** ([Conventional Commits](https://www.conventionalcommits.org/)): `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:` — und **mit Sign-off** (`-s`).
3. **PR nach `dev`** — CI muss grün sein (Lint + Tests + Build).
4. **Merge nach `dev`** (Squash oder Rebase — je nach Commits).
5. **Release:** PR `dev` → `main` → Review → Merge → Tag → Docker-Image.

Kleine, atomare Fixes (Typos, Config) dürfen direkt auf `dev`. Alles über ~20
Zeilen oder potenziell brechend → Feature-Branch + PR.

## Versionierung (SemVer)

Format `vMAJOR.MINOR.PATCH`. **MAJOR** = Breaking API / nicht rückwärtskompatible
Daten-Migration · **MINOR** = neue (kompatible) Features · **PATCH** = Bug-/
Security-Fixes. Orimora startet bei **`v0.1.0`** (Beta) — die `0.x`-Reihe
signalisiert, dass sich die API noch ändern kann; die erste produktive externe
Instanz hebt auf `v1.0.0`. Reifegrade je Feature: [ROADMAP.md](ROADMAP.md).

### Release-Prozess

```bash
yarn version --new-version 0.2.0 --no-git-tag-version   # package.json auf dev bumpen
# CHANGELOG.md aktualisieren
git commit -m "chore: release v0.2.0" && git push origin dev   # dann PR dev → main
git checkout main && git pull && git tag -a v0.2.0 -m "Release v0.2.0" && git push origin v0.2.0
# → GitHub Actions baut das Docker-Image + erstellt das GitHub Release
```

## CI/CD

| Event                    | Workflow      | Was läuft                                                                                        |
| ------------------------ | ------------- | ------------------------------------------------------------------------------------------------ |
| Push/PR auf `dev`/`main` | `ci.yml`      | Lint, Typecheck, Unit-Tests (+ Postgres/Redis), Build, Docker-Dry-Run, Security- + Lizenz-Checks |
| Tag `v*`                 | `release.yml` | Multi-Arch-Docker-Build + Push zu GHCR, GitHub Release                                           |

## Repository-Einstellungen (empfohlen)

- **`main`:** PR + grüne Status-Checks (lint, test-unit, build) erforderlich,
  Branches up-to-date, kein Force-Push.
- **`dev`:** grüne Status-Checks erforderlich; kein Force-Push.
- **Labels:** `security:` (extra Review), `breaking:`, `feature`, `fix`, `chore`.
- **Reviews** werden über [`CODEOWNERS`](.github/CODEOWNERS) geroutet.

Danke für deinen Beitrag zu Orimora.
