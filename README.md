# Orimora

**Self-hosted team knowledge base** — a collaborative rich-text editor, structured collections and tags, full-text search, and a versioned REST + MCP API. Built with SvelteKit, Svelte 5, TipTap/Yjs and PostgreSQL.

[![Status: open beta](https://img.shields.io/badge/status-open%20beta-blue)](#-status-open-beta)
[![Version](https://img.shields.io/badge/version-0.1.0--beta-blue)](CHANGELOG.md)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-green)](LICENSE)

> **Heads-up:** Orimora is in **open beta**. The codebase is functional and self-hostable, but APIs, schema and defaults may still change between beta releases. Feedback is exactly what this phase is for — see [Feedback & support](#-feedback--support).

<!-- TODO: add screenshots/GIF here before open beta (editor, collections, search). -->

---

## ✨ What it does

- **Editor** — TipTap / ProseMirror with **real-time collaboration** (Yjs + Hocuspocus), revision history, and slash commands. Math (KaTeX), Mermaid diagrams, images, code blocks.
- **Collections & tags** — A document tree with icons and ordering, plus flat tags — including **access-controlled restricted tags**.
- **Search** — PostgreSQL full-text search with fuzzy matching.
- **Comments** — Inline threads on selected text.
- **Notifications** — In-app, email, and **web push** — independent per-channel toggles.
- **Permissions** — Groups, fine-grained capabilities, and collection + tag ACLs.
- **Security** — Passwordless login with **WebAuthn passkeys**, MFA enforcement, idle-session timeouts.
- **REST API** — `/api/v1` with Bearer `kb_` API keys (tags, filters, incremental sync) and an OpenAPI spec.
- **MCP** — HTTP endpoint `/api/mcp` for Cursor and Claude Desktop, plus an **OAuth 2.1** flow for the Claude mobile app and claude.ai Custom Connectors.
- **AI assistant** — Bring-your-own LLM, encrypted at rest.
- **Obsidian plugin** — A companion plugin to **push & pull** documents between a local vault and Orimora.
- **Backups & DR** — Encrypted, off-site backups (age + rclone) with a restore runbook.
- **Gamification** — Optional points, badges, streaks and a team leaderboard.

Full feature tour: **[Introduction](https://docs.orimora.com/guides/introduction/)**.

## 🔵 Status: open beta

Current version: **`0.1.0-beta`** (see [`CHANGELOG.md`](CHANGELOG.md)). The open beta runs in a public repository — anyone can self-host, report issues and contribute. Expect rough edges and breaking changes between beta releases — pin a version for anything you care about and read the changelog before upgrading.

## 🚀 Quick start (local, Docker)

You only need **Docker Desktop** (or Docker Engine + Compose) and **Node.js 22.22+ / Yarn**.

```bash
git clone https://github.com/orimora-app/orimora.git
cd orimora
yarn install

# Postgres, Redis, Mailpit
docker compose up -d

# Configure
cp .env.example .env
# Generate four independent 64-hex secrets and paste them into .env
# (SESSION_SECRET, MAGIC_LINK_SECRET, LLM_ENCRYPTION_KEY, PUBLISHING_ENCRYPTION_KEY):
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Set INITIAL_ADMIN_EMAIL in .env to the address you will sign in with first.

# Migrate + run
yarn db:migrate
yarn dev
```

Open **http://localhost:5173**, request a sign-in link for the address in `INITIAL_ADMIN_EMAIL` and complete onboarding (creates your workspace admin). Magic-link emails land in Mailpit at **http://localhost:9025**.

The first account is bound to the operator: while no account exists, only the address in `INITIAL_ADMIN_EMAIL` gets a sign-in link. Without the variable, create the first account from the server with `node scripts/login-link.mjs <email>`. Registration is closed by default; further people join by invitation.

Full walkthrough (incl. native non-Docker setup): **[Installation](https://docs.orimora.com/guides/installation/)**.

## 🏗️ Deploy it

- **Coolify** (recommended for self-hosting) — [Coolify Setup](https://docs.orimora.com/guides/coolify/)
- **Docker Compose** (standalone) — [Deployment](https://docs.orimora.com/guides/deployment/)
- **Every environment variable explained** — [Configuration](https://docs.orimora.com/guides/configuration/)

## 🧰 Tech stack

SvelteKit + **Svelte 5 (runes)** · adapter-node · **PostgreSQL 18** via Drizzle ORM · **Redis** (sessions, rate limits, BullMQ jobs) · **TipTap/ProseMirror** + **Yjs/Hocuspocus** for collaboration · Paraglide i18n (EN + DE) · Vitest + Playwright · oxlint + Prettier. Node.js LTS, **Yarn** (not npm), no Bun.

## 📚 Documentation

Everything lives at **[docs.orimora.com](https://docs.orimora.com)**:

| Audience           | Start here                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Self-hosting / Ops | [Coolify](https://docs.orimora.com/guides/coolify/) · [Configuration](https://docs.orimora.com/guides/configuration/)                                                   |
| Developers         | [Installation](https://docs.orimora.com/guides/installation/) · [REST API](https://docs.orimora.com/guides/api-overview/)                                               |
| Using Orimora      | [Editor](https://docs.orimora.com/guides/editor/) · [Search](https://docs.orimora.com/guides/search/) · [Notifications](https://docs.orimora.com/guides/notifications/) |
| Integrations       | [MCP](https://docs.orimora.com/guides/mcp/) · [Webhooks](https://docs.orimora.com/guides/webhooks/) · [Obsidian](https://docs.orimora.com/reference/obsidian/)          |

## 💬 Feedback & support

This is a beta — please tell us what breaks and what's missing.

- 🐛 **Bug or feature request** → [open an issue](https://github.com/orimora-app/orimora/issues/new/choose) (templates provided)
- 💡 **Questions, ideas, general feedback** → [GitHub Discussions](https://github.com/orimora-app/orimora/discussions)
- 🔒 **Security vulnerability** → **do not** open a public issue; email **security@orimora.com** (see [`SECURITY.md`](SECURITY.md))
- 🙋 **Where to get help** → [`SUPPORT.md`](SUPPORT.md)

<!-- TODO: add the community channel (Mattermost) once decided. -->

## 📑 Project docs

| Topic                            | Doc                                                                       |
| -------------------------------- | ------------------------------------------------------------------------- |
| Contributing + DCO sign-off      | [`CONTRIBUTING.md`](CONTRIBUTING.md)                                      |
| Code of Conduct                  | [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)                                |
| Security policy                  | [`SECURITY.md`](SECURITY.md)                                              |
| Privacy & data flows (operators) | [`PRIVACY.md`](PRIVACY.md)                                                |
| Roadmap & feature stability      | [`ROADMAP.md`](ROADMAP.md)                                                |
| Known limitations                | [`KNOWN_LIMITATIONS.md`](KNOWN_LIMITATIONS.md)                            |
| Backup & disaster recovery       | [`BACKUP.md`](BACKUP.md) · [`DISASTER-RECOVERY.md`](DISASTER-RECOVERY.md) |

> These governance docs are maintained in **English** (source of truth) with a
> German translation alongside each (e.g. [`PRIVACY.de.md`](PRIVACY.de.md)).

## 🤝 Contributing

Branching, versioning, the **DCO sign-off** and the release process are documented in [`CONTRIBUTING.md`](CONTRIBUTING.md). All development happens on `dev`; `main` is deploy-only. By participating you agree to our [Code of Conduct](CODE_OF_CONDUCT.md).

## 📄 License

[GNU **AGPL-3.0**](LICENSE) or later © 2026 Sebastian Berger, see [COPYRIGHT](COPYRIGHT). The Affero clause means that if you run a modified Orimora as a network service, you must offer your users the corresponding source.
