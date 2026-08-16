# Changelog

All notable changes to the Orimora application are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Pre-1.0.0 releases are tracked as `0.1.0-beta.N` — minor-version bumps land
once we exit the pre-release window.

> Note: this Changelog covers only the SvelteKit application. The Obsidian
> sync plugin lives in `obsidian/` and ships with its own `obsidian/CHANGELOG.md`
> (version range `1.x.y`, unrelated to the app's `0.1.0-beta.N` line).

---

## [0.1.0-beta.28](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.27...v0.1.0-beta.28) (2026-08-16)


### Fixed

* **auth:** carry the next deep link through the magic-link flow ([3f6d624](https://github.com/Orimora-app/orimora/commit/3f6d62426ee28ec53d33cf2b72ca5ac47a0e6823))
* **oauth:** exempt the token/revocation endpoints from Kit's CSRF origin check ([b914dad](https://github.com/Orimora-app/orimora/commit/b914dadafe972b9b534514ec0c47ae15c9dabbd5))
* **oauth:** route consent redirects through a same-origin interstitial ([a183483](https://github.com/Orimora-app/orimora/commit/a18348338c1858cf4e5b274aefe8f6817798f3f2))

## [0.1.0-beta.27](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.26...v0.1.0-beta.27) (2026-08-13)


### Added

* **invite:** explain the passwordless login and welcome new members ([e2f33c1](https://github.com/Orimora-app/orimora/commit/e2f33c19f2f6dc4e0a2c7baff6427ff8ab3641ec))


### Fixed

* **auth:** gate the target collection on document create (OC-6) ([5a4860b](https://github.com/Orimora-app/orimora/commit/5a4860b8a7bec1b59ed1060436aa811da2de95ff))
* **auth:** open collections grant the team default permission (OC-1, OC-5) ([826a912](https://github.com/Orimora-app/orimora/commit/826a912e1203c386dc11f0f8cde4abce16d2270e))
* **collab:** never replace visible content with an unsynced Y.Doc (OC-3, OC-4) ([7f07024](https://github.com/Orimora-app/orimora/commit/7f07024457e387d5136586146382d56e6d1e2103))
* **collab:** render the editor honestly read-only without write access (OC-2) ([beb3cc3](https://github.com/Orimora-app/orimora/commit/beb3cc35ab50b838140de32474bdf07b6570e0ee))
* **docker:** build the client bundle with NODE_ENV=production ([6dbbd42](https://github.com/Orimora-app/orimora/commit/6dbbd42ca76bc159fcbb194fae53a08e6b1bdeed))
* **editor:** bind undo/redo keyboard shortcuts in collab mode ([2f7c0d2](https://github.com/Orimora-app/orimora/commit/2f7c0d2e74451fdffbfe3253e18b98e14128898b))
* **theme:** accept "orimora" palette in preferences schema ([0cf17fd](https://github.com/Orimora-app/orimora/commit/0cf17fdf33eeca7836267857de7e431a08523f43))

## [0.1.0-beta.26] — 2026-06-29

### Fixed

- **Authorizing multiple AI assistants no longer logs them all out** — when more than one Claude connector was authorized for the same account, a single connector refreshing a slightly stale token would revoke _every_ session at once, forcing repeated re-authorization. Reuse-detection now revokes only the affected session's token chain, so other connected assistants stay signed in.
- **MCP document listing respects the collection filter** — the `list_documents` tool, when filtered to one collection while sorting by most-recent, returned documents from all collections (the count was scoped but the list was not). It now returns only the requested collection's documents.

## [0.1.0-beta.25] — 2026-06-29

### Added

- **Gamification at a glance in the top bar** — your current streak, level and XP now appear as a compact pill in the top bar across the whole app, linking straight to the achievements section on the home page (previously the XP bar lived only in the sidebar).
- **Reworked document header** — the breadcrumb and all document actions (publish status, read/edit, icon, focus mode, the actions menu and the panel toggle) are merged into a single, aligned top bar. The publish status is now a clear dropdown, long titles wrap instead of being cut off, the document icon hangs in the margin so the title stays flush, and the action labels collapse to icons automatically when space gets tight.

### Changed

- **Document view visual refresh** — the document now sits on the light “paper” surface while the surrounding chrome (sidebar, top bar, side panel) shares one calm tone, so the document is clearly framed. Sub-documents sit in a bordered container, the required-reading bar and the version-compare view adopt the matching surfaces, and the top region reads as one seamless band.
- **Gamification reliability hardened** — point awards are now atomic and race-safe (no double awards, no orphaned badges), badge bonus XP is granted exactly once, and the point actions that had silently stopped firing are wired up again — so streak, level-up and milestone notifications work as intended. Internally the engine was split into focused modules and the daily-activity award no longer hits the database on every page navigation.
- **Leaderboard moved into the home achievements hub** — rankings, your badges and your progress now live on the home page instead of a separate route.

### Fixed

- **The right side panel remembers its state** — its open/closed state and active tab now persist across document navigation, and entering focus mode closes it cleanly.
- **No more theme flash on load** — the colour palette, typography and team branding are applied before first paint, eliminating the brief flash of the default theme.
- **Inflated badge counts corrected** — a data cleanup removes stray “Expiry Test” badges that had leaked into the global badge set and were padding everyone’s badge totals.
- Assorted Orimora-theme polish — comment buttons use the palette accent on hover (no longer blue), and hardcoded colour fallbacks were replaced with theme tokens.

### Security

- **The leaderboard no longer exposes teammates’ e-mail addresses** — the data sent to the browser dropped the e-mail field it never displayed; users without a name now show a neutral label. (The capability-gated admin gamification tools still resolve e-mail for user management.)

## [0.1.0-beta.24] — 2026-06-29

### Added

- **Collaborative document history** — a new “History” tab on each document shows a per-author timeline of every change (with origin: editor, MCP, REST/Obsidian, restore, import), a rich inline/side-by-side diff for any entry or checkpoint, one-click restore to any point in time, and named checkpoints you can create, restore, diff (“changes since here”) and delete. It is backed by the realtime CRDT itself (an append-only update log), so it captures _every_ writer — the editor and all external integrations — not just periodic snapshots, and a restore is applied as a collaboration-safe merge rather than an overwrite.
- **Configurable history retention** — a workspace setting controls how many recent document versions are kept (default 50, range 5–500). Older fine-grained history _and_ its snapshots are compacted away beyond that window to bound storage; named checkpoints always survive.
- **“Orimora” brand theme + typography** — a new selectable colour palette (Pergament & Terracotta in light, Espresso in dark) under Settings → Theme, and a new typography preset (Newsreader for headings, Hanken Grotesk for text and UI, self-hosted) under Settings → Typography. Both are opt-in and independent — the colour palette and the font set are separate settings, freely combinable; defaults are unchanged.

### Removed

- **Retired the old revision-snapshot system** in favour of the collaborative history above (BREAKING). The throttled per-document revision snapshots are no longer written, and the following internal endpoints are removed: `documents.revisions`, `documents.revisionDiff`, `documents.deleteRevision`, and the `revisionId` option on `documents.restore` (which now only restores a trashed document — point-in-time rollback moves to `documents.historyRestore`). The old “maximum revisions per document” setting is replaced by the configurable history retention above. Existing pre-migration revision snapshots are not carried over.

### Security

- **Permanent trash deletion is now authorized** — permanently deleting a document from the trash, and emptying the trash, previously required only being signed in: any team member could permanently destroy any document in their team (including ones in restricted collections they cannot read) and even live, non-trashed documents via a crafted request. Both actions now require the same authority as the regular delete (the `document.delete_any` capability plus per-document access), and only documents actually in the trash can be hard-deleted.
- **Document reordering enforces per-document access** — drag-reordering a document in the sidebar now checks write access on that specific document, not just the global capability, closing an IDOR where a member could move documents they may not edit.
- **Restricted-collection documents no longer leak into trash, archive and sidebar lists** — these listings now filter through the same read policy as every other read surface, so documents in collections a member cannot access no longer appear there.
- **Document modifier identity is server-derived** — the “last modified by” field is now always taken from the authenticated user and can no longer be spoofed by the caller.

## [0.1.0-beta.23] — 2026-06-28

### Added

- **Transfer API-key ownership** — an API key's owner can now be handed over to another team member through an audited, double-confirmed flow (the initiator proposes, the recipient accepts). This is the recovery path for the unified-authorization behaviour change below: a key whose owner lost the required capability can be transferred to a suitable owner instead of breaking the integration. The token stays the same by default so integrations keep working; the recipient may optionally rotate it for a clean cut.

### Changed

- **External document writes are collaboration-safe** — writes from the MCP API and the REST/Obsidian API to a document that is open in the realtime editor now go through the shared CRDT instead of being silently overwritten by the editor. This covers all external write paths: HTTP MCP, the REST/Obsidian API, and the desktop/stdio MCP transport (the stdio client forwards writes to the app so it never loses data nor opens a second collaboration server).

### Security

- **Unified API-key authorization** — an API key now authorizes as its owning user's _current_ capabilities (in addition to the key's scope and collection access), and never more than the owner can do. This closes a gap where a write-scoped key could act beyond its owner's permissions. **Behaviour change:** a key whose owner no longer holds the required capability now returns `403` instead of succeeding — re-grant the capability to the owner, or transfer the key's ownership to a suitable user via an audited, double-confirmed handover (see _Added_ above).
- **Folder-share links no longer expose drafts via collection export** — a published-only folder-share token could download a ZIP/HTML export of a shared collection that included the full content of unpublished draft documents, bypassing the published-only restriction every other read surface enforces. The export is now filtered to published documents for these tokens.

## [0.1.0-beta.22] — 2026-06-22

### Added

- **Secure email-change flow (dual confirmation)** — changing your account email now requires confirming from **both** the old address (to authorize) and the new address (to verify) before it takes effect. The old mailbox gets an early-warning email with a one-click reject link plus a notification after the change. A system-admin recovery override exists for the case where the old mailbox is no longer reachable.
- **SMTP gating** — email-dependent UI (email change, invitations) now reflects whether SMTP is actually configured and reachable, instead of failing silently. Admins get a live "test SMTP connection" action under settings.
- **Workspace owner protection** — each workspace now has an explicit, protected owner (distinct from system-admin). The owner can't be suspended, removed, demoted, or deleted out from under the team, and ownership can be transferred (owner-only, step-up protected, audited) from team settings.
- **Per-type × per-channel notification matrix** — the three global notification toggles plus mute list are replaced by a transparent grid of every event type × {In-app, Email, Push}. Each cell shows the _resolved_ state the send path actually uses. **Email and push are now off by default** and opt-in per event; in-app stays on.
- **AI is now the 5th document side-panel tab** — the assistant moved from a separate floating panel into a tab alongside Contents / History / Backlinks / Comments in one dockable right rail. The running stream and your typed prompt survive switching tabs; `Cmd/Ctrl+Shift+K` toggles it, and your open tab is remembered per account.
- **AI model discovery for OpenAI-compatible endpoints (BYOK)** — Settings → AI gains a "Load available models" button that queries the endpoint's `/v1/models` and fills the dropdown with real model names instead of typing exact tags by hand (Ollama / OpenRouter / OpenAI / custom).
- **Editor: block reordering** — top-level blocks can be moved with a drag handle (mouse and touch) or by keyboard (`Alt/Option + Shift + ↑/↓`).
- **Editor: "Turn into" + right-click context menu** — the bubble menu gains a "Turn into" dropdown (Text / H1–H3), and blocks have a right-click menu with Duplicate, Turn into, Copy link to heading, and Delete block.
- **Editor: single-row formatting toolbar** — the two-row toolbar is consolidated into one centered row with a block-type dropdown, a list dropdown (bullet / numbered / task), inline styles, and standalone image/link/table/rule icons. Task-list checkbox alignment is fixed.
- **Theme: warm/cool palettes and new themes** — a tint axis (neutral / warm / cool) sits orthogonal to light/dark under the new **Settings → Appearance** group. Added Dracula/Alucard and Everforest themes, plus a custom palette (pick a background + text anchor, the rest is derived).
- **Rename collections from the sidebar** — via the context menu and kebab dropdown (gated on write access).
- **Settings pages fully localized (EN + DE)** — pages that were partly or entirely German-only (notably Admin → Storage) are now fully localized; English users no longer see German strings.

### Changed

- **AI panel decomposed and faster** — refactored out of one large component into a tested reactive core; streaming preview rendering is throttled (no more O(n²) re-parsing on long responses), and Mermaid fences render consistently across panel / slash / selection-insert paths.
- **Document side panel is a real layout column** — on desktop, opening the right panel shrinks the content column natively (CSS grid) instead of overlaying it; stays a drawer on mobile. Resizable (pointer + keyboard) with persisted width; collapses to a single icon-only toggle down to 360px.
- **Notification noise reduced** — a server-side cooldown plus in-app coalescing and a content-equality gate kill the autosave notification storm (one fan-out per editing burst, no duplicate unread rows, no-op saves don't notify). MCP-driven edits now notify readers too, matching the REST/v1 paths.
- **Promoting a member to Admin now asks for confirmation** (it grants full workspace access). Member/Viewer changes are unaffected.
- **SSO discovery rate limiting is now per-email** (5/min) with the IP bucket reduced to a coarse DoS guard — a shared office IP behind CGNAT can no longer lock everyone out of SSO discovery.
- **Localized AI prompts and empty states** — German quick-prompt buttons insert German prompts (previously English), and an empty model response shows a localized empty-state instead of a raw provider error.
- **Obsidian wording corrected** — docs and README describe the plugin as explicit push/pull commands, not a continuous two-way sync.
- _Internal:_ test-suite audit + hardening; the coverage gate was repaired (it had been silently measuring 0% everywhere and passing vacuously) and re-pinned to honest thresholds; new blocking lint gates (repository write-boundary, no-DB-in-routes layering, soft-delete readers, file-size budget, conventional-commit + secret pre-commit hooks); oxlint warnings are now hard CI failures; code comments and test titles translated to English; docs upgraded to Starlight 0.40 / Astro 6.4.8.

### Fixed

- **Soft-deleted documents and collections no longer leak (P0-1…P0-7)** — trashed items were still surfacing in backlinks (panel + link index), the collaborative editor, notification fan-out, template conversion, collection export/import, dashboard counts, breadcrumbs, and search. All readers now filter `deletedAt`, and a CI gate prevents new unfiltered readers. No cross-tenant exposure was involved.
- **Team-branding reset** persisted black (`#000000`) instead of clearing the brand color; reset now clears it so buttons follow the active theme again.
- **Unsaved tab/panel state on navigation** — a tab change made just before navigating away (and an in-progress panel resize on unmount) could be lost; both are now flushed/released on cleanup.

### Security

- **SCIM deactivation hardened (off-boarding + last-admin)** — the last-admin lockout guard, credential revocation, and collab-socket termination previously ran only on the SCIM `DELETE` verb. `PATCH/PUT active:false` (the canonical Okta/Entra deprovisioning op) and provisioning bypassed all three, allowing tenant lockout and "deactivated" users keeping live sessions, API keys, and OAuth tokens. Every active⇔suspended transition now goes through one guarded path.
- **Unified SSO provisioning + cross-tenant guard** — the JIT team-binding and cross-tenant account-takeover guard, previously duplicated inline (and untested) in the OIDC and SAML callbacks, are unified into one provisioning use-case so the two security-critical paths can't drift apart. Pinned by characterization tests.
- **Infrastructure failures are no longer silently swallowed** — across ~190 audited catch blocks, DB/Redis/storage/queue faults during sign-in, SSO callbacks, search, backups, queue health, and step-up now escalate to the error tracker instead of being logged-and-continued. Magic-link send failures return a neutral 503 and alert rather than faking success.
- **Email-change tokens** are hashed at rest with a dedicated secret, single-use, and race-safe; the apply is transactional.
- **Dependency advisories cleared** — `yarn audit` is clean again (notably nodemailer → 9.x for a CRLF/TLS issue, plus dompurify, vite, undici, ws, hono, markdown-it patches).

### Migration notes

- **Migrations 0089–0092** run automatically on deploy (`docker-entrypoint.sh`): `0089` adds the sparse notification `channels` column with a privacy backfill, `0090` drops the legacy notification columns (expand-contract, safe for a rolling deploy), `0091` adds the dual-confirmation email-change tokens, `0092` adds the protected `teams.ownerUserId`.
- **Behavioral default change:** after upgrade, **email and push notifications are OFF by default** for every user (the 0089 backfill); users opt back in per event in the new notification matrix. In-app notifications are preserved.
- **No new required env var.** The email-change secret falls back to existing secrets (a dedicated `EMAIL_CHANGE_SECRET` is recommended in production). The only `.env.example` additions are the optional, commented `ADDRESS_HEADER` / `XFF_DEPTH` trusted-proxy settings (for correct client IPs / rate-limiting behind a reverse proxy outside the Coolify path).

## [0.1.0-beta.21] — 2026-06-17

### Added

- **MCP OAuth 2.1 for mobile** — the Claude mobile app and claude.ai Custom
  Connectors can now authorize against `/api/mcp` via a browser OAuth flow
  (Authorization Code + PKCE + Dynamic Client Registration). Discovery is served
  at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`;
  a consent screen lives at `/oauth/authorize`. Connected apps are listed and
  revocable under **Settings → Developers → Authorized Apps**. Refresh tokens
  rotate with reuse-detection; access tokens are short-lived and audience-bound.
  See `guides/mcp` → "Claude Mobile / Custom Connector (OAuth)".
- **Per-user web-push channel toggle** — push notifications can be disabled per
  account (not just per device) under Settings → Notifications.

### Changed / Migration notes

- Existing `kb_…` API keys are **unchanged** — Cursor / Claude Desktop / Obsidian
  keep working exactly as before. The OAuth flow is additive.
- `MCP_OAUTH_ENABLED` defaults to **true**. Self-hosted operators MUST set
  `APP_URL` to their public **https** origin (the OAuth issuer is derived from
  it); enabling OAuth while `APP_URL` is on localhost logs a warning and hands
  out unusable discovery URLs. New env vars (`MCP_OAUTH_*`,
  `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`) are documented in `.env.example`; all
  have safe defaults. Set `MCP_OAUTH_ENABLED=false` to present as Bearer-only.
- New migration `0068_oauth_mcp_tables` adds five `oauth_*` tables.

### Security

- **Account deletion can no longer orphan a workspace** — the sole remaining
  administrator is blocked from deleting their own account (checked up front and
  again at email-confirm time); transfer admin rights to another member first.
- **Workspace deletion hardened** — now transactional (members detached, their
  sessions revoked, and the team dropped atomically), step-up protected for admins
  who hold a second factor, and audited (`team.delete`) before the cascade.

## [0.1.0-beta.20] — 2026-05-16

**Dependency consolidation + runtime LTS migration release.** 22 commits
on top of beta.19, focused on bringing the entire toolchain forward in
controlled waves with full local test gates between each merge.

### Drag & Drop stability note

**Zero DnD files touched since beta.19** — `src/lib/components/sidebar/`
and `src/lib/components/editor/` are byte-identical to the beta.19 tag.
The Tiptap 3.22 → 3.23.4 bump did not pull in any DnD-relevant changes
(it only added `autoTrim` to CharacterCount). The sidebar Drag & Drop
remains pinned to the post-`b96a5b3` known-good state.

### Runtime

- **Migrated production runtime to Node 24 LTS (Krypton)** across all
  layers in a single coordinated commit: Dockerfile (`node:22-alpine` →
  `node:24-alpine` for both `base` and `production` stages),
  `@types/node` (`^22` → `^24`), CI `NODE_VERSION` env (`22` → `24`),
  and introduced an `engines.node: ">=22.0.0"` floor.
- **Rejected Dependabot's auto-proposed Node 26 (Current) bump (#8)** —
  the Node.js project explicitly states production should only run
  Active or Maintenance LTS. Node 26 only becomes LTS in October 2026.
  Same rationale for closing `@types/node@25` (#18).
- **Added LTS guardrails to `.github/dependabot.yml`**: semver-major
  bumps for `@types/node` and Docker `node` are now ignored so future
  Current releases can't sneak in.

### Build / Toolchain

- TypeScript `5.9.3` → `6.0.3` (#22) — clean compile, no source changes
  required.
- Vite `6.x` → `8.0.13`, `@sveltejs/vite-plugin-svelte` `5` → `7`,
  SvelteKit `2.57` → `2.60` (#13).
- vitest `3.x` → `4.1.6`, `@playwright/test` `1.49` → `1.60`,
  `@vitest/coverage-v8` `4` (#16).
- svelte-check `4.4.6` → `4.4.8` (#19), Prettier `3.8.3`, oxlint
  `1.65.0`, lint-staged `15` → `17` (#17), zod `4.3.6` → `4.4.3` (#20),
  Tiptap group `3.22` → `3.23.4` (#14), katex `0.16.45` → `0.16.47`
  (#21), @inlang/paraglide-js `2.15` → `2.18` (#24).

### Runtime libraries

- **Hocuspocus `3.4.4` → `4.0.0`** (#15) — required source change in
  `src/lib/server/collaboration/hocuspocus.ts`: the v4 API migrated
  `onAuthenticatePayload.requestHeaders` from a Node `IncomingHttpHeaders`
  object to a Web Standard `Headers` instance, and `handleConnection`
  now expects a Web `Request` instead of a Node `IncomingMessage`. Added
  a small `toWebRequest()` adapter and switched the cookie read to
  `requestHeaders.get('cookie')`. Collab tests 17/17 green.
- **undici `7.25.0` → `8.3.0`** (#27) — defensive source change in
  `src/lib/server/utils/safe-outbound-fetch.ts`: undici 8 enables HTTP/2
  by default, and we have no H2 test coverage for the outbound receivers
  (user-defined webhook URLs, OIDC providers, AI image hosts, URL unfurl
  targets). Pinned the SSRF-protected Agent to `allowH2: false` so
  behaviour matches undici 7 exactly. SSRF + webhook tests 24/24 green.
- bullmq `5.73.3` → `5.76.8` (#26), nodemailer `8.0.5` → `8.0.7` (#25),
  isomorphic-dompurify `3.9.0` → `3.13.0` (#23).

### CI / Actions

- All `actions/*` bumped (#9): `upload-artifact` 4→7, `checkout` 4→6,
  `setup-node` to v6.
- All `docker/*` bumped (#10): `login-action` 3→4, `metadata-action`
  5→6, `build-push-action` 6→7, `setup-buildx-action` to v4.
- `aquasecurity/trivy-action` `0.28` → `0.36` (#12).
- `softprops/action-gh-release` `2` → `3` (#11).
- Dependabot now targets `dev` instead of `main` for all three
  ecosystems (npm / github-actions / docker), restoring the
  `dev → main` flow defined in `.cursor/rules/git.mdc`.

### Fixed

- **F-03-018b** — invitation acceptance no longer writes the deprecated
  `users.role` column; user is attached to the appropriate system group
  (`Members` / `Viewers`) via `updateUserSystemGroup`. Added two
  regression tests in `src/lib/server/services/invitations.test.ts`
  (one for the `member` invite path, one for the `viewer` path).
- **F-03-018c** — first-admin onboarding refactored to
  bootstrap-groups-first → update user → assign Admins group. Stops
  the last in-tree write to `users.role`.
- **Phase 2 unblocked**: both fixes together clear the last productive
  writes to `users.role`, so the `DROP COLUMN users.role` migration
  planned for `v0.2.0` is now safe to run.

### Audit

- Two new findings tracked in `internal/audit-2026-q2/triage.md`
  (F-03-018b and F-03-018c) and both closed in the same release;
  status counts updated to reflect the maturity-doctrine correction
  (every known issue is filed as a finding, not silently absorbed).

### Known limitations carried over from beta.19

- Sidebar Drag & Drop has no automated test coverage — manual smoke
  test before each release is still required.
- F-08-006b structural rate-limit solution for `/api/mcp` (token-bucket
  or per-method buckets) is still queued as P2. The quick-fix raising
  the fixed-window cap to 240 req/min from beta.19 remains in place.
- 27 P2 / P3 audit findings remain open across packages 3–9.

---

## [0.1.0-beta.19] — 2026-05-16

**Big-bang release closing a ~3-month gap after beta.18.** No intermediate
tag was cut while the Pragmatic Drag & Drop migration (ADR 0002) stabilised;
this release marks the first known-good Snapshot after that work has settled.

### Drag & Drop stability note

The sidebar Drag & Drop has been **fully migrated** to
`@atlaskit/pragmatic-drag-and-drop` (ADR 0002), with auto-scroll and
tree-hitbox extensions. Stabilisation took multiple iteration passes
(`7b59f14` → `b96a5b3`). **No DnD code has changed since `b96a5b3`** — every
subsequent commit (audit waves, ADR 0004 role-migration, MCP fixes) leaves
the sidebar DnD untouched. If you observe regressions, the most likely
suspect is the original migration cluster, not the audit-driven changes
on top.

### Added

- **AI / LLM**
    - AI image generation via `/image` slash command, Replicate + OpenAI image
      providers, settings UI split into Text Models + Image Generation
      sections, full-width subdoc grid, localised 429s
      (`b0a07de`, `52e9285`, `74d781b`, `09b08b3`, `3a7148e`, `4c4f521`)
    - AI slash commands with inline prompt popup, i18n selection bubble,
      AI panel as side panel on desktop (≥1024px)
      (`006723d`, `826be5a`, `e042baa`)
    - Brain shortcut tools for Karpathy-style AI memory in MCP server, plus
      new internal docs section explaining the brain template
      (`249d09a`, `f76c4c2`, `fc6a273`)
    - Editor: TipTap undo/redo toolbar buttons (collab-aware), TrailingNode
      extension, Print / "Als PDF" action
      (`b82264b`, `e18e8e6`)
- **MCP HTTP transport**
    - Streamable HTTP endpoint hardened: per-API-key rate-cap, per-process
      AccessMap cache, audit log for write tools, `ai.use` capability gate
      on `ai.chat` / `ai.images.generate`
      (`787e062`, `880a184`, `8e7215d`)
    - SSE keep-alive heartbeat (`:heartbeat\n\n` every 15s) so idle GET
      long-polls survive reverse-proxy idle-timeouts (F-08-006c) — closes
      the reconnect storm that previously surfaced as "MCP server
      disconnected" in Claude Desktop
      (`642c09c`)
- **Collaboration**
    - Collection-level access control with restrict toggle, group support
      in collection access modal
      (`0e1b513`, `3854d53`, `5ef5c9b`)
- **Notifications & PWA**
    - Installable PWA shell + Web Push notifications
      (`86c6bc0`)
    - Admin-configurable gamification point expiry
      (`852defc`)
    - n8n bridge via `notification.created` webhook event
      (`9648594`)
- **Publishing & Export**
    - ZIP export of documents (Markdown + bundled images) from doc menu
      (`db24b5a`)
    - Publishing channels: UI ↔ schema sync, delivery_id consistency,
      image handling
      (`52291e5`)
- **Topbar / UX**
    - Clickable `Cmd/Ctrl + K` hint next to notification bell
      (`f60c0c3`)
    - Doc-page replaced status & view-mode buttons with segmented toggles
      (`642d334`)

### Changed

- **ADR 0004 — `role` → `capabilities` migration (Phases 1.1 → 1.5)**
    - `SessionUser.capabilities` is now the canonical authorisation surface;
      `SessionUser.role` removed from the internal surface (`45a184e`)
    - `users.role` DB column is now nullable; bootstrap migration handles
      NULL-role users explicitly (`a5c0dc2`, `f144805`)
    - `/api/v1/me` derives the legacy `role` field from capabilities and
      sends an HTTP `Sunset` signal (`3af0b00`, `e4e87f7`)
    - `/api/users.updateRole` deprecated in favour of
      `/api/users.updateSystemGroup`; old route still works as a forwarder
      but sends RFC 8594 `Sunset` + RFC 8288 `Link rel="deprecation"` + RFC
      9745 `Deprecation: true` on every response (`a339fd9`, `608a8cd`)
    - Internal `updateUserRole` service removed; replaced by
      `updateUserSystemGroup` which pivots system-group memberships
      transactionally with last-admin guard
- **ADR 0003 — Permission refactor sprint (Strang 1, Phases 1 → 5)**
    - Foundation: `assertResourceAccess` + fail-closed `canOnResource`
      (`6424fb3`)
    - Migrated `renameDocument`, `updateDocument`, `togglePublish`,
      `archive`, `unarchive`, `delete`, `restore`, `deleteRevision`,
      `saveDocumentContent`, `duplicateDocument`, Hocuspocus, Comments,
      Tags to the `ServiceActor` pattern
      (`631f9ef`, `f558334`, `b2cdf35`, `afa5506`, `6fcc4e2`, `091bf2c`)
    - Tags subsystem: ADR-0003 migration removed last permission-bypass
      surface; new bulk-resolve ACL helper for list contexts (perf)
      (`a139cdb`)
    - Removed dead `permissions.*` routes; hardened `setPermission`
      (`6e21b7f`)
- **Performance & types**
    - `noUncheckedIndexedAccess` enabled with `firstRowOrThrow` helper —
      services, routes, tests and Svelte components narrowed for the new
      nullable indexed access (ADR 0005)
      (`6159d84`, `4a2038b`)
- **CI**
    - Full suite runs on `main` only; PRs to `dev` run lint + build —
      keeps PR feedback fast without sacrificing the merge gate
      (`15be35e`)
    - Dependabot config for npm, actions and docker images
      (`0c3d7e1`)
    - Migration journal CI check + production image now includes schema
      TS sources for runtime drift detection
      (`5fb11da`, `9038790`, `d4cee2f`)
- **Queues**
    - Webhook cleanup worker split off the main worker; delivery
      concurrency bumped (`4de6d4a`)

### Fixed

- **Sidebar Drag & Drop (Pragmatic DnD migration)** — too many fixes to
  enumerate individually; the cluster culminates in `b96a5b3` ("prevent
  draggable-parent from eating doc link clicks + safer table menu
  pointer-events"). Touch / iPad support, cross-hierarchy moves,
  cross-collection moves, optimistic updates and drop indicators all
  validated against the new transport
- **Editor**
    - Duplicate `TrailingNode` extension removed (StarterKit already ships
      one) (`f745b3e`)
    - Bubble + table menus no longer intercept editor clicks (`51f82cd`)
    - `editorInstance` no longer nulled in doc-reset effect, force re-render
      on `setEditable`, persist view-mode (`cee6e41`, `39deb35`)
    - `/image` slash popup styled via theme tokens, no longer dismisses
      when clicking outside while typing (`47ce73d`, `3dd4582`)
- **AI image generation** — security & quality hardening pass post-MVP
  (`eb0a73b`)
- **Doc page** — single page-level scroll via `.main-content`, only
  breadcrumbs + toolbar sticky, `dvh`-safe heights
  (`0bcb08e`, `dd0f66f`)
- **Diff highlighting, Mermaid, toolbar / panel coupling** —
  `0f7f3f0`, `4f3075a`
- **Export** — attachment image URL rewriting on ZIP export
  (`393f0a9`)
- **Docker production image**
    - Runs as non-root (`43d48da`, F-11-001)
    - Includes `scripts/lib` (migration runner) (`48cb7b7`)
    - Fails CLOSED on migration crash — refuses to start server
      (`ae64cd8`)
- **E2E**
    - Pass `baseURL` to browser context in global-setup (`33b6283`)
    - Auth coverage expanded from 4 → 16 scenarios (F-12-013) (`463402f`)
- **Collaboration**
    - Allow any localhost port in dev for WebSocket origin (F-07-002
      follow-up) (`bf438dd`)
    - Cap persisted Yjs state size to defuse storage DoS (F-07-004)
      (`bba77b7`)
    - Contextual Escape + error handling in CommentPanel (F-07-005,
      F-07-006) (`6f1dd6b`)
- **MCP**
    - Per-API-key rate limit raised 60 → 240/min after production
      reproduction showed the original cap was too tight for legitimate
      Claude-Desktop init-bursts (F-08-006b) (`b640ddc`)

### Security

This release closes the bulk of the **2026-Q2 Audit** — 111 findings
fixed since beta.18. Highlights below; complete tracking lives in
`internal/audit-2026-q2/triage.md`.

- **All P0 + P1 findings closed** across packets 01 (auth/sessions),
  02 (permissions), 03 (API layer), 04 (public API/webhooks), 07
  (editor/collab), 08 (AI/MCP), 11 (Docker), 12 (CI/tooling)
- **Auth hardening** (Strang 1 Phase 4)
    - Cross-API-key forgery, magic-link token reuse, OAuth state binding,
      WebAuthn IDOR, brute-force per-IP rate limit, idle session timeout,
      fail-closed Redis on auth endpoints
    - (`c79262c`, `5daf11b`, `8ab6c47`, `ffc9dc9`, `974afd3`)
- **SSRF consolidation** with connect-time pinning across documents,
  webhooks, AI/MCP, publishing (F-03-005, F-04-006/007, F-08-003/004)
  (`a1cf9c1`, `1b34dd0`)
- **Path traversal** blocked in documents.export ZIP and
  publishing-git-mirror (`cd289a6`, `980aa75`, F-03-026)
- **Permission bypass cluster** — 3 P1 fixes
  (`64e7da7`, F-03-009 + F-03-027b + F-03-030)
- **Tag-permission group bypass** + DOA upsert (F-02-004) (`b2f329a`)
- **Comments cross-team resolve** via arbitrary comment UUID
  (F-03-025) (`6fcc4e2`)
- **MCP capability gate** for write tools + AccessMap cache
  (`880a184`, `8e7215d`)
- **Magic-bytes** validation on image uploads — avatars and team logos
  (F-03-004, F-03-022) (`d0bc96e`)
- **Rate-limit fail-OPEN** policy reviewed and documented; security
  endpoints + cost-bound endpoints (AI/LLM) now fail-CLOSED
  (`5daf11b`)
- **Markdown XSS** regression suite (F-03-007 verification) (`ad96236`)
- **Suggest mentions** rate-limited to prevent user enumeration
  (F-03-020) (`a8fa0b4`)
- **Restricted-tag ACL filtering** in user-facing listings (F-03-033)
  (`bc169ee`)
- **Internal error message** no longer leaked from `importMarkdownZip`
  (F-03-017) (`aae54e8`)
- **Email field** redacted from `users.list` for non-admin viewers
  (F-03-034) (`b10b474`)
- **`yarn audit`** went from 36 → 0 vulnerabilities (`779a394`)

### Deprecated

- `/api/users.updateRole` — use `/api/users.updateSystemGroup`.
  `Sunset: 2026-11-15` header sent on every response. Old route remains
  functional as a soft-deprecation forwarder during the deprecation window.

### Architecture Decisions (new ADRs)

- ADR 0003 — Service-Layer Permission Pattern (`ServiceActor`,
  `assertResourceAccess`)
- ADR 0004 — `role` → `capabilities` migration (Phases 1.1 → 1.5
  shipped; 1.3b + 2 still scheduled for v0.2.0)
- ADR 0005 — `noUncheckedIndexedAccess` + `firstRowOrThrow`

### Known limitations carried into v0.1.0-beta.19

- **`users.role` column** still written in two creation paths:
  invitation-accept (`services/invitations.ts:213-228`) and onboarding
  first-admin (`onboarding/+page.server.ts:82`). Bootstrap migrates
  immediately to groups so no auth drift, but both block the Phase-2
  `DROP COLUMN` migration in v0.2.0. Tracked as F-03-018b/c.
- **No automated tests** cover the sidebar DnD interaction layer.
  Manual smoke-test remains the only functional verification — please
  retest after any sidebar / editor / collab change.
- **MCP rate-limit is fixed-window**, not token-bucket. 240/min absorbs
  current init-burst patterns with the SSE-heartbeat in place, but the
  structural fix (per-method buckets or Lua-based token-bucket) is
  tracked as F-08-006b.

---

## [0.1.0-beta.18] — pre-history

Tagged before this Changelog existed. See `git log v0.1.0-beta.18` for
historical commits.
