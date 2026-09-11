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

External contributions are welcome. Orimora (the app) is **AGPL-3.0-or-later**;
the plugins/clients (`obsidian/`, `wordpress/`, `kirby/`,
`packages/n8n-nodes-orimora/`) are **MIT** — your contribution is published under
the license of the area you change.

Instead of a heavy CLA we use the **Developer Certificate of Origin (DCO)**: every
commit needs a `Signed-off-by` line certifying you have the right to contribute
the code (text: <https://developercertificate.org/>). It's automatic:

```bash
git commit -s -m "feat: ..."   # adds "Signed-off-by: Name <mail>" from your git config user.*
```

PRs without a sign-off will be asked to add one before merge (`git rebase --signoff`).

## Branching model

```
main ─────────────────●────────●────────●──── stable, tagged releases
                     ↑        ↑        ↑
dev ──●──●──●──●──●──┘──●──●──┘──●──●──┘──── active development
      ↑  ↑     ↑
      feature/  fix/  chore/ ──────────────── short-lived branches
```

| Branch           | Purpose                                           | Protection                                          |
| ---------------- | ------------------------------------------------- | --------------------------------------------------- |
| `main`           | Stable, releasable. Every commit is deployable.   | Protected: no direct push; only via PR from `dev`   |
| `dev`            | Active development. Features and fixes land here. | Protected: PR required, CI must be green            |
| `feature/<name>` | New feature                                       | Branch from `dev`, merge into `dev`                 |
| `fix/<name>`     | Bug fix                                           | Branch from `dev`, merge into `dev`                 |
| `chore/<name>`   | Tooling, dependencies                             | Branch from `dev`, merge into `dev`                 |
| `hotfix/<name>`  | Critical production fix                           | Branch from `main`, merge into `main` **and** `dev` |

### Workflow

1. **Develop:** `git checkout -b feature/my-feature dev`
2. **Atomic commits** ([Conventional Commits](https://www.conventionalcommits.org/)): `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:` — and **sign off** (`-s`).
3. **PR into `dev`** — CI must be green (lint + tests + build).
4. **Merge into `dev`** (squash or rebase, depending on the commits).
5. **Release:** PR `dev` → `main` → review → merge → tag → Docker image.

Small, atomic fixes (typos, config) may go directly to `dev`. Anything over ~20
lines or potentially breaking → feature branch + PR.

## Versioning (SemVer)

Format `vMAJOR.MINOR.PATCH`. **MAJOR** = breaking API/non-backward-compatible data
migration · **MINOR** = new (compatible) features · **PATCH** = bug/security fixes.
Orimora starts at **`v0.1.0`** (beta) — the `0.x` series signals the API may still
change; the first external production instance flips it to `v1.0.0`. See also
[ROADMAP.md](ROADMAP.md) for per-feature stability.

### Release process

```bash
yarn version --new-version 0.2.0 --no-git-tag-version   # bump package.json on dev
# update CHANGELOG.md
git commit -m "chore: release v0.2.0" && git push origin dev   # then PR dev → main
git checkout main && git pull && git tag -a v0.2.0 -m "Release v0.2.0" && git push origin v0.2.0
# → GitHub Actions builds the Docker image + creates the GitHub Release
```

## CI/CD

| Event                   | Workflow      | What runs                                                                                        |
| ----------------------- | ------------- | ------------------------------------------------------------------------------------------------ |
| Push/PR on `dev`/`main` | `ci.yml`      | lint, typecheck, unit tests (+ Postgres/Redis), build, Docker dry-run, security + license checks |
| Tag `v*`                | `release.yml` | multi-arch Docker build + push to GHCR, GitHub Release                                           |

## Repository settings (recommended)

- **`main`:** require PR + green status checks (lint, test-unit, build), require
  up-to-date branches, no force-push.
- **`dev`:** require green status checks; no force-push.
- **Labels:** `security:` (extra review), `breaking:`, `feature`, `fix`, `chore`.
- **Reviews** route via [`CODEOWNERS`](.github/CODEOWNERS).

Thank you for contributing to Orimora.
