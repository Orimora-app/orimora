> 🇬🇧 English · [🇩🇪 Deutsch](KNOWN_LIMITATIONS.de.md)

# Known Limitations

Honest, current limitations for the closed beta. None are secret; surfacing them
is part of the trust model. See [ROADMAP.md](ROADMAP.md) for maturity levels and
[BACKUP.md](BACKUP.md) for data safety.

## Deployment & operation

- **Server-hosted, not local-first.** Orimora runs as a server app (PostgreSQL +
  Redis + Node). Your data sovereignty comes from **self-hosting + open Markdown
  export + AGPL**, not from local/offline-first storage. The Obsidian plugin is
  the client-side, local-leaning piece.
- **Single-node assumptions.** Background workers and realtime collaboration
  assume one app instance per deployment; horizontal scaling is untested.
- **Backups are your responsibility.** Restore is documented
  ([DISASTER-RECOVERY.md](DISASTER-RECOVERY.md)); take a DB backup before applying
  destructive migrations.

## Import / export

- **Synchronous export/import.** Exports and imports run in-request (no job-queue
  polling). Very large collections can be slow; this is acceptable for beta.

## AI

- **Content is sent to the provider you configure.** Enabling AI sends document
  content/prompts to your chosen OpenAI-compatible endpoint. There is no
  Orimora-operated AI. See [PRIVACY.md](PRIVACY.md).
- **MCP tools run with the caller's permissions** (two-level authz) — they are
  not autonomous agents and have no elevated/file-system access, but an API key
  you hand out can do what its scopes allow. Scope keys narrowly.

## Integrations / plugins

- **Obsidian:** beta; not on the community registry — install from source.
- **WordPress (v0.2.0):** one folder share per site; mapping via a JSON textarea;
  import is synchronous; a re-imported image creates a **new** media file (the old
  one is orphaned — a WordPress quirk).
- **Kirby (v0.1.0, preview):** the sync engine is unit-tested, but the **Panel UI
  is not yet verified against a live Kirby instance**; flat page tree (no nesting
  yet); images stay as absolute URLs (no local sideload yet); full pull each sync.
- **n8n node (experimental):** not yet on the n8n registry.
- Integration UI labels for "experimental/beta" and AI disclosure are currently
  **documentation-only**; in-app badges/dialogs are a planned UX task.

## UX / features

- **Revision-diff UX** is functional but still being polished (before/after
  rendering, large-document readability).
- **Mobile:** the app targets 375 px and up; some admin-heavy screens are best on
  a larger viewport.

## Repository / history

- **Git history** predates the "Orimora" rename and the publishing rework; older
  commits may reference earlier names. History is **not** rewritten (it would
  require a force-push). The current tree is clean.

## Security side-notes (tracked)

- The Kirby panel build pulls `esbuild@0.25.x` via kirbyup, separate from the
  app's pinned `0.28.x` — folded into the next security pass.

---

_Found something not listed here? For security issues see [SECURITY.md](SECURITY.md);
otherwise open a discussion/issue._
