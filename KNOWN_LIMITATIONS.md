> 🇬🇧 English · [🇩🇪 Deutsch](KNOWN_LIMITATIONS.de.md)

# Known Limitations

Honest, current limitations for the open beta. None are secret; surfacing them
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
- **Off-site backups over SFTP do not verify the server's host key.** Backups are
  encrypted before they leave the host, so they cannot be read in transit, but an
  attacker in the network path could intercept the SFTP password or discard
  backups. WebDAV and Backblaze B2 targets use TLS and are not affected.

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
- **WordPress (beta):** one folder share per site; import is synchronous; a
  re-imported image creates a **new** media file (the old one is orphaned — a
  WordPress quirk).
- **Kirby (beta):** flat page tree (no nesting yet); a refresh re-pulls the full
  shared set each run (no incremental pull yet).
- **n8n node (experimental):** not yet on the n8n registry.
- Integration UI labels for "experimental/beta" and AI disclosure are currently
  **documentation-only**; in-app badges/dialogs are a planned UX task.

## Editing

- **Editing needs a WebSocket connection.** The editor stays read-only until
  the live connection to the server stands. Behind a proxy or firewall that
  blocks WebSocket upgrades, documents can be read but not edited.
- **Text typed while disconnected lives in the open tab only.** It is sent once
  the connection is back. If the tab is closed or reloaded before that, it is
  lost; there is no local draft storage yet.
- **A document whose stored content the editor cannot convert is read-only.**
  This can affect content that predates a change of the editor's format. It is
  never replaced by an empty document. Admins find such documents under
  **Settings → Dashboard → Documents the editor cannot open**; repairing one is
  a manual step for now.

## UX / features

- **Revision-diff UX** is functional but still being polished (before/after
  rendering, large-document readability).
- **Mobile:** the app targets 375 px and up; some admin-heavy screens are best on
  a larger viewport.

## Repository / history

- **Git history** predates the "Orimora" rename and the publishing rework; older
  commits may reference earlier names. History is **not** rewritten (it would
  require a force-push). The current tree is clean.

## Sign-in & recovery

- **The first account needs the operator.** While no account exists, sign-in
  links go only to the address in `INITIAL_ADMIN_EMAIL`; without that variable
  the first account is created with `scripts/login-link.mjs` inside the
  container. There is no setup wizard in the browser, on purpose: it would let
  the first visitor claim the instance.
- **A lost second factor of the owner needs the server.** Other admins cannot
  reset the team owner's second factor. The owner, and the only admin of a team,
  recover with `scripts/reset-mfa.mjs` inside the container.
- **Google, Microsoft and single sign-on do not ask for the Orimora
  authenticator code.** A passkey does not either. The second factor of those
  sign-ins is the provider's (or the passkey itself). Where that matters,
  enforce MFA at the provider.

## Security side-notes (tracked)

- The Kirby panel build pulls `esbuild@0.25.x` via kirbyup, separate from the
  app's pinned `0.28.x` — folded into the next security pass.

---

_Found something not listed here? For security issues see [SECURITY.md](SECURITY.md);
otherwise open a discussion/issue._
