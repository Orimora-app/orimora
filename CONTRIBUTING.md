# Contributing to Orimora

> 🇬🇧 English · [🇩🇪 Deutsch](CONTRIBUTING.de.md)

Thanks for your interest in contributing. This guide covers how to get set up,
how we branch and release, and the legal basics (sign-off + licensing).

- **Conduct:** by participating you agree to our [Code of Conduct](CODE_OF_CONDUCT.md).
- **Security:** never file security issues publicly — see [SECURITY.md](SECURITY.md).
- **Getting help / questions:** see [SUPPORT.md](SUPPORT.md).
- **Maturity of features:** see [ROADMAP.md](ROADMAP.md) and [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Getting started

```bash
# Prerequisites: Node.js LTS (22/24), yarn (not npm), Docker (for Postgres + Redis)
git clone https://github.com/orimora-app/orimora.git
cd orimora
yarn install
cp .env.example .env          # set at least SESSION_SECRET, MAGIC_LINK_SECRET, DATABASE_URL, REDIS_URL
docker compose up -d          # local Postgres + Redis + Mailpit
yarn db:migrate
yarn dev
```

Before you open a PR, the same gates CI runs must pass locally:

```bash
yarn run check     # svelte-check / typecheck (strict, no `any`)
yarn lint          # oxlint + prettier --check + migration/env/openapi lints
yarn test          # vitest (unit + integration)
```

Project conventions (code language English, Svelte 5 runes, Drizzle, i18n via
Paraglide, two-level authorization, hand-written migrations, …) live in the
nested `CLAUDE.md` files — read the one for the area you touch.

## Before you open a pull request

For a typo, a broken link or a small documentation fix: just send the PR.

For everything else — a feature, a refactor, a dependency, a behaviour change —
**please open an issue first** and let us agree on the direction. The project is
maintained by a very small team with a fairly specific idea of where it is going,
so a PR that arrives unannounced may be declined even when the code is good. An
issue costs you ten minutes; a rejected pull request costs you a weekend.

Issues labelled `accepted` are agreed and free to pick up. `good first issue` and
`help wanted` are the best places to start.

## Contributions & licensing (DCO)

External contributions are welcome. Orimora (the app, this repository) is
**AGPL-3.0-or-later**; the plugins and clients live in their own repositories and are **MIT**
([Obsidian plugin](https://github.com/Orimora-app/orimora-obsidian-plugin),
[n8n node](https://github.com/Orimora-app/n8n-nodes-orimora),
[WordPress importer](https://github.com/Orimora-app/orimora-wordpress-importer),
[Kirby importer](https://github.com/Orimora-app/orimora-kirby-importer)) — your
contribution is published under the license of the repository you change.

Instead of a heavy CLA we use the **Developer Certificate of Origin (DCO)**: every
commit needs a `Signed-off-by` line certifying you have the right to contribute
the code (text: <https://developercertificate.org/>). It's automatic:

```bash
git commit -s -m "feat: ..."   # adds "Signed-off-by: Name <mail>" from your git config user.*
```

A check on every pull request verifies the sign-off; it must be green before merge.
To add a missing one: `git rebase --signoff dev`.

## Branching model

```
main ─────────────────●────────●────────●──── stable, tagged releases
                     ↑        ↑        ↑
dev ──●──●──●──●──●──┘──●──●──┘──●──●──┘──── active development
      ↑  ↑     ↑
      feature/  fix/  chore/ ──────────────── short-lived branches
```

| Branch           | Purpose                                           | Rules                                                                   |
| ---------------- | ------------------------------------------------- | ----------------------------------------------------------------------- |
| `main`           | Stable, releasable. Every commit is deployed.     | Maintainers only: fast-forwarded from `dev`. Do not open PRs against it |
| `dev`            | Active development. Features and fixes land here. | Target of every PR. CI and the sign-off check must be green             |
| `feature/<name>` | New feature                                       | Branch from `dev`, PR into `dev`                                        |
| `fix/<name>`     | Bug fix                                           | Branch from `dev`, PR into `dev`                                        |
| `chore/<name>`   | Tooling, dependencies                             | Branch from `dev`, PR into `dev`                                        |

### Workflow

1. **Develop:** `git checkout -b feature/my-feature dev`
2. **Atomic commits** ([Conventional Commits](https://www.conventionalcommits.org/)): `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:` — and **sign off** (`-s`).
3. **PR into `dev`** — CI must be green (lint, types, tests, build, security and
   license checks, sign-off).
4. **A maintainer merges** by rebase or squash, never with a merge commit. The
   history stays linear because the release tooling reads it commit by commit.
5. **Release:** a maintainer fast-forwards `main` to `dev`; see below.

Maintainers may commit small fixes (typos, config) directly to `dev`.

## Versioning (SemVer)

Format `vMAJOR.MINOR.PATCH`. **MAJOR** = breaking API/non-backward-compatible data
migration · **MINOR** = new (compatible) features · **PATCH** = bug/security fixes.
Orimora starts at **`v0.1.0`** (beta) — the `0.x` series signals the API may still
change; the first external production instance flips it to `v1.0.0`. See also
[ROADMAP.md](ROADMAP.md) for per-feature stability.

### Release process

Releases are automated with [release-please](https://github.com/googleapis/release-please).
Nobody bumps the version or edits `CHANGELOG.md` by hand — both are derived from
the commit messages, which is why the Conventional Commit type matters (`feat:`
and `fix:` end up in the changelog).

1. A maintainer fast-forwards `main` to `dev`. That deploys the hosted instance.
2. release-please opens (or updates) a release PR with the version bump and the
   changelog.
3. Merging that PR creates the tag and the GitHub release; `release.yml` then
   builds the multi-arch Docker image, scans it and pushes it to GHCR.

## CI/CD

| Event                   | Workflow             | What runs                                                                                        |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------------------ |
| Push/PR on `dev`/`main` | `ci.yml`             | lint, typecheck, unit tests (+ Postgres/Redis), build, Docker dry-run, security + license checks |
| Pull request            | `dco.yml`            | every commit carries a `Signed-off-by` line                                                      |
| Push on `main`          | `release-please.yml` | opens or updates the release PR; tags the release once it is merged                              |
| Release tag `v*`        | `release.yml`        | multi-arch Docker build, image scan, push to GHCR                                                |

## Labels, triage and review

How issues and pull requests are labelled and prioritised is described in
[`.github/TRIAGE.md`](.github/TRIAGE.md). Reviews are requested automatically via
[`CODEOWNERS`](.github/CODEOWNERS).

Thank you for contributing to Orimora.
