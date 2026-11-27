# Technical Debt Register — Orimora-App

Living list of known, deliberate technical debt: things we shipped a pragmatic
interim for, with the proper fix recorded. Append new items; keep `Status` current.
Severity reflects user/operational impact, not effort.

> **Closed for new entries (2026-11-22).** Technical debt is tracked as GitHub issues with the
> label `tech-debt` from now on, so there is one list. This file stays as the record of TD-1 to
> TD-7. See `audit/2026-11-22-issue-triage-agent-design.md`.

| ID   | Item                                                     | Severity | Status        |
| ---- | -------------------------------------------------------- | -------- | ------------- |
| TD-1 | Container image is amd64-only (no arm64)                 | Low      | Fixed (11-27) |
| TD-2 | Full Playwright E2E suite drifted from UI + not CI-gated | Medium   | Fixed (08-17) |
| TD-3 | Attachment GC does not protect history-only image refs   | Low      | Fixed (08-17) |
| TD-4 | MCP OAuth reuse-detection over-revokes (re-auth loops)   | Medium   | Fixed (06-29) |
| TD-5 | MCP `list_documents` ignores collectionId on the list    | Medium   | Fixed (06-29) |
| TD-6 | dev:main back-merge commits break release-please         | Medium   | Fixed (06-29) |
| TD-7 | Dependency security was coupled to commit cadence        | Medium   | Fixed (08-12) |

---

## TD-1 — Container image is amd64-only (no arm64)

**Opened:** 2026-06-23 · **Status:** Fixed (2026-11-27) · **Severity:** Low

> **Resolution (2026-11-27):** the proper fix below, as described. `release.yml` builds
> amd64 on `ubuntu-latest` and arm64 on a native arm64 runner, scans each image with
> Trivy, pushes per-arch digests and merges them into one manifest that a final step
> checks for both platforms (`9c461bd`). It first ran with `v0.1.0-beta.30`: the release
> workflow had never started for a release-please tag (GITHUB_TOKEN events start no
> workflows), so release-please now dispatches it on the new tag (`9c1cccc`). Verified:
> `ghcr.io/orimora-app/orimora:0.1.0-beta.30` lists `linux/amd64` and `linux/arm64`; the
> same Dockerfile built natively for arm64 ran the full stack (fresh migrations,
> onboarding, collaborative editing, clean SIGTERM) at about 290 MB idle and 315 MB
> under load (issue #53). The CI/CD guide and the self-hosting article describe it.

### What

The released container image (`ghcr.io/orimora-app/orimora`) is built for
**`linux/amd64` only** (`.github/workflows/release.yml`, `platforms: linux/amd64`).
There is no `linux/arm64` variant.

### Why (the interim)

The release workflow originally targeted `linux/amd64,linux/arm64`. Building arm64
on the amd64 GitHub-hosted runner means **QEMU emulation**, which is so slow and
memory-hungry that the runner was OOM-killed ~20 min into the arm64 stage (the job
died with all post-Trivy steps showing null conclusions) — both with and without
layer cache. arm64 multi-arch never built successfully. To unblock the
`v0.1.0-beta.22` release we dropped to amd64-only (commit `aad944e`).

### Impact

- **None for current production:** the deploy target (Coolify on Hetzner) is amd64.
- **Affects only ARM self-hosters:** Apple Silicon, ARM VMs, AWS Graviton / Ampere
  cannot `docker pull` a matching image. Relevant for open-beta distribution
  breadth, not for our own hosting.

### Proper fix

Re-add arm64 via a **native arm64 runner**, not QEMU:

- A matrix build — amd64 on an x86 runner, arm64 on `ubuntu-24.04-arm` (GitHub-hosted
  ARM) or a self-hosted ARM runner — each pushing a per-arch digest, then a final
  step that merges them into one **multi-arch manifest** (`docker buildx imagetools
create`). Native builds are fast and don't exhaust the runner.
- Re-run Trivy per-arch (or on the merged manifest) before publishing.

### Effort / priority

Medium effort (CI matrix + manifest merge + verify), low priority — no current
deployment needs arm64. Revisit if/when ARM self-hosting is a real beta ask.

### References

- `.github/workflows/release.yml` (the `platforms: linux/amd64` comment)
- Release saga + decision: `CHANGELOG.md` (0.1.0-beta.22), memory `release-process-and-pipeline`

---

## TD-2 — Full Playwright E2E suite drifted from the current UI and is not CI-gated

**Opened:** 2026-06-28 · **Status:** Fixed (2026-08-17) · **Severity:** Medium

> **Resolution (2026-08-17):** three parts. (1) **Seed:** `global-setup.ts` now calls
> `helpers/seed.ts`, which idempotently creates one collection + document through the
> app's own JSON API, so the interaction specs always have something to act on.
> (2) **Spec repair:** editor/documents/collections/sidebar-menu specs rewritten for the
> current UI (textarea title, collapsed-by-default `.toolbar`, hover-revealed row
> actions, sidebar tree instead of the retired collection page, `ControlOrMeta+…` for
> macOS/Linux parity; Shift+F10 tests are `fixme` on darwin where Chromium fires no
> keyboard contextmenu). Along the way the suite caught a REAL production bug: Svelte
> interpolated `{6}` inside the group-modal's hex-color `pattern` attribute, so HTML5
> validation silently blocked every group creation via the UI (fixed in the same
> change-set). (3) **CI gate:** PRs keep the fast `@smoke` subset; pushes to `main`
> run the FULL suite in the existing E2E job, so the specs cannot silently drift again.

### What

The full E2E suite (`yarn test:e2e`) is **partially broken against the current UI**. A
clean local run (fresh prod build of `main` @ `80c5876`, fresh migrated test DB, Mailpit
magic-link auth, prod `node server.js` on :4000) produced **30 passed / 28 failed / 5
skipped**. The failures are entirely in the UI-interaction specs:
`editor.spec.ts`, `documents.spec.ts`, `collections.spec.ts`, `groups.spec.ts`,
`sidebar-context-menu.spec.ts`.

The failures are **not application regressions** — they are stale tests + a missing seed:

- **No seed data:** the editor/document specs click `.action-btn` (the per-collection
  "New document" button). On a fresh DB with no collection that button does not exist →
  the page shows "No documents yet" and the click times out. There is no global seed that
  creates a starter collection (`e2e/global-setup.ts` only establishes the auth session).
- **UI drift:** e.g. `collections.spec.ts` expects a "New Collection" click to navigate to
  `/collection/…`; the current UI stays on `/home`, so the assertion fails.

Verified non-regression: the release that prompted this run changed **0 `.svelte`/frontend
files** (server-only: collaboration, services, mcp, v1 API, hooks), the server logged **0
errors** during the run, and the app shell rendered fine. The `@smoke` subset
(`yarn test:e2e:smoke`, 14 tests) passed **14/14**.

### Why it went unnoticed

CI only gates on the **smoke** subset (`.github/workflows/ci.yml` runs
`yarn test:e2e:smoke`). The full suite is never executed in CI, so these specs silently
drifted from the UI as it evolved.

### Impact

- **No production impact** — purely test-suite rot.
- **Coverage gap:** the interactive editor/collection/groups flows have no working
  automated regression net today; a real break in those areas would not be caught.

### Proper fix

- Add E2E seeding (a starter collection + a document) — either in `global-setup.ts` or a
  per-spec fixture — so interaction specs have something to act on.
- Update the drifted specs to the current UI (collection creation flow, sidebar context
  menus, editor entry points).
- Once green, **add the full suite to the CI gate** (or a nightly job) so it can't drift
  again. If keeping it smoke-only is the deliberate choice, mark the rest `test.fixme()`
  with a reason rather than leaving them silently failing.

### How to reproduce locally

Fresh prod-like harness (what CI's E2E job approximates): create + migrate a
`knowledgebase_test` DB, `yarn build`, start `node server.js` on `:4000` with the E2E env
(`DATABASE_URL`→test DB, `SMTP_HOST/PORT`→Mailpit, `MAILPIT_URL`, `ORIGIN=APP_URL=http://localhost:4000`,
prod encryption keys), then `E2E_BASE_URL=http://localhost:4000 yarn test:e2e`.

### Effort / priority

Medium effort (seeding + spec updates + CI wiring), medium priority — worth doing before
relying on E2E as a safety net for editor/collection work (e.g. the upcoming Option-C
collaborative-history feature, which reworks the editor save path).

---

## TD-3 — Attachment GC does not protect images referenced only by document history

**Opened:** 2026-06-28 · **Status:** Fixed (2026-08-17) · **Severity:** Low

> **Resolution (2026-08-17):** captured-refs index (option 1). `persistContent` — the
> single content writer for all three write paths — records every local image src into
> `document_history_image_refs` (migration 0100, unique per (document, url), cascade on
> document delete); the GC unions that table into its reference set. Deliberate
> over-protection: refs live as long as the document, even past history pruning.
> Residual gap: history states written before 0100 have no refs (binary Yjs log is not
> retroactively scannable) — live content was always protected.

### What

`sweepDereferencedAttachments` (`services/attachment-gc.ts`) builds its team-wide
reference set from `documents.content` only (incl. trash + archived). Images that
are referenced **only** by a past state in the collaborative history
(`document_updates` / `document_snapshots`) — added to a document then later
removed from the live content — are not in that set and are swept after the 48h
grace period. Restoring such a point-in-time then yields a broken image reference.

### Why (the interim)

Introduced by the Phase-6b hard-cut (`refactor(history)!: drop documentRevisions`).
The retired `documentRevisions` table stored full ProseMirror JSON, so the GC could
scan it for image srcs and keep those attachments alive within the revision
retention window. The new history stores **binary Yjs state**, which is not
scannable for `/uploads/...` srcs without reconstructing each point-in-time. Doing
that on every GC run (per document, per team) was out of scope for the retirement
and would be expensive; we accepted the gap for the beta rather than block it.

### Impact

- **Edge case only:** an image must be added, then removed from the live document,
  then survive the 48h grace unreferenced, before it is swept. The _current_
  content of every document is always protected.
- **Effect:** a history diff / restore of the in-between state shows a broken image.
  No impact on live documents or current content.

### Proper fix

One of:

- **Captured-refs index:** when capturing a history update, extract and persist the
  set of `/uploads/...` srcs it introduces (a small side table), and union that into
  the GC reference set. O(1) per GC run, no reconstruction.
- **Reconstruct-and-scan:** reconstruct each document's retained snapshots and scan
  the JSON. Simpler, but O(docs × snapshots) per run.

Tie this to the history retention/DSGVO follow-up (design §10): attachments should
share the history's retention window, not outlive or under-live it.

### References

- `services/attachment-gc.ts` (the `KNOWN LIMITATION (TECH-DEBT TD-3)` comment)
- `audit/2026-06-28-collaborative-history-design.md` §10 (retention / DSGVO)

---

## TD-4 — MCP OAuth reuse-detection over-revokes (re-auth loop with >1 client)

**Opened:** 2026-06-29 · **Status:** Fixed (2026-06-29) · **Severity:** Medium

### What

`grantRefreshToken` reuse-detection, on seeing an already-revoked refresh token,
calls `revokeAllForUserClient(userId, clientId)` — it nukes **every** access +
refresh token for the whole `(user, client)` pair, not just the rotation chain the
stale token belonged to (`token.ts:225-226`).

### Why (the interim)

Strict RFC-6819 reuse-detection: a replayed (rotated/stolen) refresh token must
invalidate the compromised lineage. Revoking by `(user, client)` was the simplest
blast radius and is "fail-safe" security-wise (revokes too much, never too little).

### Impact

Availability/UX, not a vulnerability — but it breaks the "authorize once, stay
connected" goal:

- A client gets a **1h** access token (`accessTokenTtlSeconds`) + a **30d** refresh
  token (`refreshTokenTtlSeconds`), rotated on every refresh.
- claude.ai connectors occasionally present a slightly stale refresh token (retry /
  concurrent refresh / cached token). That trips reuse-detection.
- Because revocation is scoped to `(user, client)`, this **collateral-revokes every
  other legitimate session on the same client_id** — e.g. two Claude connectors the
  user authorized → both die together → forced re-authorization, with no expiry
  shown on Orimora's "authorized apps" page (that lists the consent grant, not the
  tokens). Observed live 2026-06-29: "both Claudes authorized 08.06, suddenly need
  re-auth."
- Note: concurrent rotation of the _same_ token is already handled gracefully (the
  `revoked_at IS NULL` claim guard, `token.ts:242`, returns `already rotated` without
  nuking) — the over-revocation is specifically the reuse path.

### Proper fix

Scope reuse-detection revocation to the **rotation family**, not `(user, client)`:

- Cheapest, no migration: from the presented (revoked) token, walk
  `replacedByTokenId` forward and revoke only that chain (+ its access tokens). The
  forward link already exists (`db/schema/oauth.ts:149`); other clients' chains stay
  intact.
- Cleaner long-term: add a `family_id` (root-token id, inherited on rotation) and
  `revoke … WHERE family_id = rt.family_id`.
- Optionally also push the access-token TTL up (e.g. 1h → a few hours) and/or ensure
  each connector/device registers a **distinct client_id** so families never overlap.

### Effort / priority

Small (the chain-walk variant is ~20 lines + tests). Priority **medium** — it
directly undermines the MCP-connection reliability we're maturing toward, and is a
recurring "why do I keep getting logged out" papercut.

### References

- `src/lib/server/auth/oauth/token.ts` (`grantRefreshToken`, `revokeAllForUserClient`)
- `src/lib/server/db/schema/oauth.ts:149` (`replaced_by_token_id` lineage link)
- `src/lib/server/config.ts:516-518` (access/refresh TTLs)

---

## TD-5 — MCP `list_documents` ignores the collectionId filter on the returned list

**Opened:** 2026-06-29 · **Status:** Fixed (2026-06-29) · **Severity:** Medium

### What

`list_documents` with a `collectionId` filter returns the correct filtered `total`
(e.g. `total: 1` for Inbox) but the `documents` array is **unfiltered** — it returns
documents from every collection (observed 2026-06-29: Inbox filter → `total: 1` but
50 docs from Areas/Projekte/… in the array).

### Impact

Wrong/misleading results for any MCP client that filters by collection — the count
says one thing, the list another. Low security impact (still team-scoped, no
cross-team leak), but a correctness bug that makes the tool unreliable for scoped
listing.

### Proper fix

Apply the `collectionId` predicate to the document query, not only to the count.
Add an integration test asserting every returned doc has the requested
`collectionId` and that `documents.length === total` for a single-doc collection.

### Effort / priority

Small. Priority **medium** (it's a plainly-wrong API response).

### References

- MCP `list_documents` handler (`src/lib/server/mcp/…` document listing)

---

## TD-6 — The dev:main back-merge workflow breaks release-please auto-detection

**Opened:** 2026-06-29 · **Status:** Fixed (2026-06-29) · **Severity:** Medium

> **Resolution (2026-06-29):** (1) the Git workflow in root `CLAUDE.md` now
> **rebases** `dev` onto `origin/main` (`--force-with-lease`) instead of merging, so
> `main` stays linear and release-please only ever sees conventional commits; (2)
> `release-please-action` pinned back to **@v4** in the workflow (the v5 bump produced
> the broken 1.0.0 run); (3) dependabot now ignores the v5+ major until it's verified
> on a linear-history release. The "verify v5" item below remains the open follow-up.

### What

Our release flow is a tension between two models:

- **CLAUDE.md workflow:** all work on `dev`; `main` is only ever advanced via
  `git push origin dev:main` (fast-forward), which requires `git merge origin/main`
  into `dev` first whenever `main` has commits `dev` lacks.
- **release-please:** creates commits **on `main`** (the merged Release PR = a
  version-bump + CHANGELOG commit).

So after a release PR merges, `main` has a commit `dev` doesn't, the next
`git merge origin/main` creates a **non-conventional merge commit** ("Merge
remote-tracking branch 'origin/main' into dev"), and the `dev:main` fast-forward
puts that merge commit on `main`. release-please **v5** then collapses the range
onto the merge commit, fails to parse it (`unexpected token ' '`), counts 0
commits, and skips — so the real `fix`/`feat` commits underneath never produce a
release PR (observed 2026-06-29: beta.26 had to be cut manually).

### Impact

- Every release after the first needs manual intervention (the back-merge commit
  poisons the next release-please run). Defeats the automated-versioning goal.
- No correctness/security impact — code still deploys via Coolify; only the
  version/tag/changelog automation breaks.

### Proper fix

Make the dev↔main history **linear** so release-please only ever sees conventional
commits. Options:

- **Rebase, don't merge:** sync `dev` via `git rebase origin/main` (then
  force-push `dev`) instead of `git merge origin/main`, so `dev:main` stays a clean
  fast-forward with no merge commit. Simplest behavioural change.
- **Drop the dev:main dance for releases:** let release-please own `main` and merge
  feature work to `main` via squash-merged PRs (each a single conventional commit),
  retiring the `dev:main` fast-forward for the release path.
- Either way, verify under release-please **v5** (the v4→v5 bump landed 2026-06-29
  and at minimum changed merge-commit handling; re-evaluate v5 vs pinning v4).

### References

- `.github/workflows/release-please.yml`, root `CLAUDE.md` (Git workflow §)
- Run 28399019804 log ("commit could not be parsed: … Merge remote-tracking branch")
- Manual beta.26 cut: `CHANGELOG.md` (0.1.0-beta.26)

---

## TD-7 — Dependency security was coupled to commit cadence

**Opened:** 2026-08-12 · **Status:** Fixed (2026-08-12) · **Severity:** Medium

> **Resolution (2026-08-12):** (1) new `.github/workflows/dependency-audit.yml` runs
> `yarn audit` + `licenses:check` + `yarn outdated` every Monday 06:00 UTC and files
> (or comments on) a `dependencies` issue on findings — the cron that root `CLAUDE.md`
> already described but that never existed; (2) `ci.yml`'s `pull_request` trigger now
> covers `dev`, so Dependabot PRs are actually gated; (3) the backlog itself was
> cleared by an in-range lockfile refresh (`chore(deps)`, 59 → 0 advisories).

### What

Three independent gaps meant a newly-published advisory could sit unreported
indefinitely:

- **No scheduled audit.** Root `CLAUDE.md` documents a "Wöchentlicher Cron (Mo 06:00
  UTC): `dependency-audit`, `outdated-check`, `license-check`" as established. No
  workflow had a `schedule:` trigger at all — only `ci.yml`, `release-please.yml` and
  `release.yml` existed. The documentation described intent, not reality.
- **`yarn audit` only ran on push/PR.** So dependency risk was a function of commit
  frequency. Between the last commit (2026-07-03) and 2026-08-12, **59 advisories**
  accumulated — 5 low / 32 moderate / **22 high**, of which **13 high were in
  production dependencies** (`undici`, `linkify-it`, `fast-uri`, `ip-address`) — with
  nothing reporting them. The last CI run had been green because the advisories were
  published after it.
- **Dependabot PRs ran no checks.** `ci.yml` triggered on `pull_request: branches:
[main]`, but Dependabot opens every PR against `dev`. All 16 open PRs had **zero**
  status checks and therefore reported as `MERGEABLE / CLEAN` — "clean" meaning
  "nothing ran", which reads identically to "everything passed".

Compounding it, both npm PR limits were saturated (10/10 for `/`, 5/5 for `/docs`),
so Dependabot had stopped opening anything new after 2026-07-20 — including any
security-motivated bump.

### Why (the interim)

The strategy comment in `ci.yml` deliberately defers E2E/security/licenses from `dev`
pushes to `main` to keep solo-dev iteration fast (F-12-004). That trade-off is sound
on its own; what was missing is that nothing else covered the gap it opened. The
`pull_request: [main]` scope looks correct until you notice which branch Dependabot
actually targets.

### Impact

- **No exploitation path was found** — the accumulated advisories were reachable-in-
  principle, not confirmed-exploited, and `ip-address` (a plausible SSRF-bypass
  candidate) was verified **not** to be on the `safeOutboundFetch` path; it only
  backs the MCP SDK's rate limiter.
- **Real risk was the blind spot itself:** the first signal would have been a red
  security gate on whatever unrelated PR came next, weeks later.

### Follow-up (still open)

The refresh surfaced a **phantom dependency**: `collaboration/hocuspocus.ts` imports
`ws` directly while `package.json` never declared it — it resolved only via hoisting,
and broke the moment `@hocuspocus/server` moved to `crossws`. `@types/ws` _was_
declared, so the runtime package was a plain oversight. Nothing gates this class of
bug today; a check that every bare import in `src/` maps to a declared dependency
would catch the next one. Worth folding into `yarn lint` alongside the other
architecture gates.

### References

- `.github/workflows/dependency-audit.yml` (new), `.github/workflows/ci.yml` (trigger)
- `.github/dependabot.yml` (`open-pull-requests-limit` per ecosystem)
- Root `CLAUDE.md` §"Wöchentlicher Cron", §"Security-Audits"
