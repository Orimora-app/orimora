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

## [Unreleased]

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
