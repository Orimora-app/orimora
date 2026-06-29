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

## [1.0.0-beta.26](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.26...v1.0.0-beta.26) (2026-06-29)


### ⚠ BREAKING CHANGES

* **documents:** permanentlyDeleteDocument and emptyTrash now take a ServiceActor instead of a raw teamId and enforce document.delete_any; callers must pass an authorized actor.
* **documents:** enforce per-resource authz on reorderDocument (D-1, HIGH)
* **history:** drop the document_revisions table (Option C, Phase 6b)
* **history:** retire the old revision-snapshot system (Option C, Phase 6a)
* **api:** filter v1 collection export to published docs for folder-share tokens (security)
* **auth:** a write-scoped API key whose owner lacks the required capability now returns 403 (was: allowed). Documented in CHANGELOG; audited ownership-transfer escape is planned at the end of the plan.

### Added

* **ai:** discover available models from OpenAI-compatible endpoints (BYOK) ([0f85032](https://github.com/Orimora-app/orimora/commit/0f85032701fa3d4745c5a5157a625973590460d1))
* **api-keys:** ownership-transfer backend core (E7) ([4473778](https://github.com/Orimora-app/orimora/commit/4473778d54ae24e4cf33fe540a972a791ddc440e))
* **api-keys:** ownership-transfer endpoints (E7) ([d1eff95](https://github.com/Orimora-app/orimora/commit/d1eff95c7bba98f4ff8c8b489d1736bbab62c2ea))
* **api-keys:** ownership-transfer UI in developer settings (E7) ([cca868a](https://github.com/Orimora-app/orimora/commit/cca868a4ab7f8ee747e5b974fc7bba8d533d778b))
* **api:** add mapAppError taxonomy boundary and adopt it in representative routes (M-2) ([76a6dd4](https://github.com/Orimora-app/orimora/commit/76a6dd4e3a4cb9070fcbbd3686d250545deeee63))
* **api:** route REST v1 body writes through the Body-Command Port ([06bd56a](https://github.com/Orimora-app/orimora/commit/06bd56a1d36bf1b063241addd8764982fa819a0a))
* **attachments:** enable dereferenced-attachment GC (drop dry-run) ([4194feb](https://github.com/Orimora-app/orimora/commit/4194feb82ceb2f501b8add2fac1870c7113fa403))
* **attachments:** GC dereferenced image attachments (dry-run) + keep documents.content current from Yjs ([2a3dbfb](https://github.com/Orimora-app/orimora/commit/2a3dbfbe1c6acb3889376a8ec51d83ba04a2a193))
* **auth:** account-primary rate limit on SSO discovery (M-5, CGNAT) ([6596e44](https://github.com/Orimora-app/orimora/commit/6596e44ad0448f9aa09c59af4f3ff7e4eca3716e))
* **auth:** close H-1 — escalate magic-link infra failures instead of faking success (M-3, L-1) ([66f3996](https://github.com/Orimora-app/orimora/commit/66f399663444c9f9c8e63ac14269ef0b564fedc0))
* **auth:** unify API-key authorization on Model A across REST v1 (security) ([966c3d3](https://github.com/Orimora-app/orimora/commit/966c3d3cd853c917e1746c302ae0afb13c669128))
* **auth:** unify OIDC/SAML SSO provisioning + A3-H-1 cross-tenant guard (M-3) ([f743c02](https://github.com/Orimora-app/orimora/commit/f743c022ec3b939c596edaf74d1423246966fba9))
* **collab:** add Body-Command Port (in-process, not yet wired) ([95c8d3b](https://github.com/Orimora-app/orimora/commit/95c8d3bae5e04749ccfe82f0ea10de64a6c7ce16))
* **collab:** add recordCollabBodyMetadata helper (Stage 3.1, additive) ([8f1228d](https://github.com/Orimora-app/orimora/commit/8f1228d548df7b729f950d0f5c5a772f4a6d253f))
* **collab:** blame/timeline API (Option C, Phase 3) ([f1f86ea](https://github.com/Orimora-app/orimora/commit/f1f86ea90deaa4cca694ea3eef2b699e039cf10c))
* **collab:** capture editor (WS) writes into the history log (Option C, Phase 1) ([b039488](https://github.com/Orimora-app/orimora/commit/b0394881ab1a66129c44b59d363210fc7003ec3a))
* **collab:** capture external (MCP/REST) writes in the history log (Option C, Phase 1) ([2049acc](https://github.com/Orimora-app/orimora/commit/2049acc1fc11e5da4675348fcea14606f74673b8))
* **collab:** document-history append log + replay (Option C, Phase 1) ([385c488](https://github.com/Orimora-app/orimora/commit/385c488f1e8dcf37b08df6b50394b18de2c9a181))
* **collab:** guard external body writes on collaborative docs ([a78cf94](https://github.com/Orimora-app/orimora/commit/a78cf94aa9c156cf08b7438e12c4d40914b3832f))
* **collab:** history delta compaction + GC (Option C, Phase 2b) ([bb6fd7e](https://github.com/Orimora-app/orimora/commit/bb6fd7ed9d0e3c850afe2cebca9f7c78602e6a3c))
* **collab:** history snapshots + snapshot-window replay (Option C, Phase 2a) ([a54e419](https://github.com/Orimora-app/orimora/commit/a54e419c57614adb186bf4629e5fbaf817f00853))
* **collab:** restore + named checkpoints (Option C, Phase 4) ([ae4f1ec](https://github.com/Orimora-app/orimora/commit/ae4f1ec42a5389b4b5d8f76fc5b8b004b2e2eb20))
* **collections:** allow renaming collections from the sidebar menu ([4368ef5](https://github.com/Orimora-app/orimora/commit/4368ef57f71406750f475f3af28fb78e41639eb9))
* **doc:** Batch 1 — wrap title, drop DOC-id display, cap subdoc grid ([32fce1d](https://github.com/Orimora-app/orimora/commit/32fce1d78fdb680ae899546593220411bc58b144))
* **doc:** Batch 2 — merge breadcrumb + meta into one aligned topbar ([f608b80](https://github.com/Orimora-app/orimora/commit/f608b80cd0d86982f2b5bc873ba3d78f38bf6c0a))
* **doc:** far-right icon-only panel toggle; drop in-panel close button ([f87bcd0](https://github.com/Orimora-app/orimora/commit/f87bcd0cd7671c158fb6212417ae59780f07759b))
* **doc:** make AI the 5th side-panel tab (P3) ([57b3155](https://github.com/Orimora-app/orimora/commit/57b3155dcce98622d933e487a618f514e9bb399d))
* **doc:** persist open side-panel tab per user; layering polish (P4) ([25cabb5](https://github.com/Orimora-app/orimora/commit/25cabb504f10dd6919f1d6fe5c0364832f8f31d1))
* **doc:** single panel toggle in meta bar + icon-only tabs at narrow width ([0ea0be7](https://github.com/Orimora-app/orimora/commit/0ea0be74f6117e65beddbb670d7964a6df60c516))
* **doc:** status dropdown + container-query labels in the top bar ([832267c](https://github.com/Orimora-app/orimora/commit/832267c87038ce9fac41613531527b9259e9b5cf))
* **editor:** block drag handle on pragmatic-drag-and-drop ([3d28037](https://github.com/Orimora-app/orimora/commit/3d28037c65885d6cc1e71a30175b98215ac57ac6))
* **editor:** bubble turn-into menu + block right-click context menu ([8088f05](https://github.com/Orimora-app/orimora/commit/8088f0544d1706f2ea582ea1a7685d832da419a1))
* **editor:** dock the doc side panel as a grid column (overlay → grid) ([30f4018](https://github.com/Orimora-app/orimora/commit/30f4018f6729e350ee6000f2ab873dbdb101c079))
* **editor:** reorder top-level blocks via keyboard (Alt+Shift+arrow) ([345eb91](https://github.com/Orimora-app/orimora/commit/345eb91dfb965d1b6759d99a01571f90dd9dd8ef))
* **editor:** single-row formatting toolbar with block/list dropdowns; fix task-list alignment ([cbca1ff](https://github.com/Orimora-app/orimora/commit/cbca1ff2c0964d6c0cec598304610609cceffe4d))
* **errors:** add AppError taxonomy and handleAppError boundary (M-1, M-2) ([aa14cf9](https://github.com/Orimora-app/orimora/commit/aa14cf977fefbbe495bb76ac943d7f25b92be48f))
* **event-bus:** fail-loud on emit into an empty subscriber registry (PR-7, partial) ([318e0aa](https://github.com/Orimora-app/orimora/commit/318e0aa0ab6309ca97bab18cfd05587a7f1e7e27))
* **gamification:** central action registry + blocking lint gate (PR-1) ([2d57062](https://github.com/Orimora-app/orimora/commit/2d5706286dbc7f1d96ac9490d365ecac986d9974))
* **gamification:** cross-viewport topbar streak/level pill (placement A) ([a866505](https://github.com/Orimora-app/orimora/commit/a8665058cb0fca31f444fd93710dc17b70b43534))
* **gamification:** show XP in the topbar pill + add leaked-badge cleanup script ([e00bc02](https://github.com/Orimora-app/orimora/commit/e00bc026e953cb590bcda43137dfe0f4b6ef67b8))
* **gamification:** streak milestones beyond 365 + align badge thresholds (PR-6) ([98cfaa5](https://github.com/Orimora-app/orimora/commit/98cfaa5f71213c02c6a1214b2de68ae09d9c36d7))
* **gamification:** wire the three dead actions, closing G-1 (PR-2) ([8722e96](https://github.com/Orimora-app/orimora/commit/8722e9695b742bcbe2eb75ef8a7df6ed4af37b4b))
* **history:** collaborative-history UI panel (Option C, Phase 7) ([c6c8c4d](https://github.com/Orimora-app/orimora/commit/c6c8c4dfc9192f1867bfa76162a1cc68a29979db))
* **history:** per-team retention for the collaborative history ([522f348](https://github.com/Orimora-app/orimora/commit/522f348ab20f565c3a36c646ebe6944f7a08e278))
* **i18n:** localize hardcoded German UI strings in settings pages (EN + DE) ([ecc553f](https://github.com/Orimora-app/orimora/commit/ecc553fb5e94598bb6924e300895f05c68caa5e6))
* **mcp:** add transport-aware body-write service (not yet wired) ([288d1be](https://github.com/Orimora-app/orimora/commit/288d1bea606ef3cbea9cb55190a791ff1e2fee4e))
* **mcp:** route HTTP-MCP body writes through the Port; stdio stays guarded ([569eceb](https://github.com/Orimora-app/orimora/commit/569eceb1c83c0fc0a582494b632b2c0da2a5ee3b))
* **mcp:** stdio body writes via internal RPC to the in-process Port (B2) ([f1d928d](https://github.com/Orimora-app/orimora/commit/f1d928dfbdd51bbcd7a663b2ea700c73410e2e44))
* **members:** confirm before promoting to Admin; fix CLAUDE.md migration note ([bda44c5](https://github.com/Orimora-app/orimora/commit/bda44c542438f869d5b27b989420cf46ea24d489))
* **notifications:** add preference resolver + default matrix (N-1, N-2, phase 1) ([f8a5b3d](https://github.com/Orimora-app/orimora/commit/f8a5b3de6d6e96d138c5956acd51326becce6578))
* **notifications:** cooldown + coalescing + content-equality gate (N-3, phase 2) ([69e9a86](https://github.com/Orimora-app/orimora/commit/69e9a861b491687964f943f40636a6581b861a2f))
* **notifications:** MCP document edits notify readers too (N-4, phase 2) ([5cee300](https://github.com/Orimora-app/orimora/commit/5cee300107a2228676d1187f643afebb3ab06230))
* **notifications:** per-type × per-channel settings matrix (N-5, phase 3) ([548ff95](https://github.com/Orimora-app/orimora/commit/548ff95a01a7c53bd5b2a8146e4e7f6428b709b4))
* **notifications:** per-type channel storage + privacy-default send path (N-1, N-2, phase 1) ([06181df](https://github.com/Orimora-app/orimora/commit/06181df8bd4541064ec0b24573adc454da35ec49))
* **observability:** escalate webhook-record and backup-metadata failures to the tracker (P0-6, P0-7) ([30b1f3b](https://github.com/Orimora-app/orimora/commit/30b1f3b7e31b54513512c7683dd5ccfbbdf1a20e))
* **repositories:** add userRepository owning email normalization (M-4, C1) ([8bc1896](https://github.com/Orimora-app/orimora/commit/8bc1896af31434b8bd9bc144bb448b3ded60ec44))
* **security:** central publishedOnly filter + lint gate (L-AUDIT-2) ([689c792](https://github.com/Orimora-app/orimora/commit/689c7924863779572ee2a51534bc7c03887af8ea))
* **security:** dual-confirm email change + SMTP gating + workspace owner protection ([508fa6b](https://github.com/Orimora-app/orimora/commit/508fa6b897b3547f07886bd744657eceffa6b9f4))
* **theme:** add "Orimora" brand colour palette + typography preset ([5f3261e](https://github.com/Orimora-app/orimora/commit/5f3261e056890a4fb9352ffab539e48449619ac9))
* **theme:** custom palette + Dracula/Everforest themes; fix brand reset ([bbb568c](https://github.com/Orimora-app/orimora/commit/bbb568c48922370cd2108bf781801dad56c98b5b))
* **theme:** warm/cool color palettes as a second theming axis ([3f5b310](https://github.com/Orimora-app/orimora/commit/3f5b310053acf138f9a05598a37446a6cded906b))
* **tooling:** add monolith, commit-msg and secret lint gates with tests ([959b0a4](https://github.com/Orimora-app/orimora/commit/959b0a4424986da0c27d10c7ff56c8623e26ab6c))
* **uploads:** allow folder-share tokens to read published attachments (scoped) ([feb1e5f](https://github.com/Orimora-app/orimora/commit/feb1e5ffc6139d51e98335e7abf26788e9c668fd))
* **utils:** add central normalizeEmail helper (C1) ([d44e741](https://github.com/Orimora-app/orimora/commit/d44e7419132dbeac30e738ed1ff397a9aa964a17))


### Fixed

* **ai:** localize quick-prompt instructions (DE buttons inserted EN prompts) ([a420ef4](https://github.com/Orimora-app/orimora/commit/a420ef4a7313f8169ab8049e4e15b50525055bb6))
* **ai:** show localized empty-state when the model returns no content (P5-N1) ([b1bd8fb](https://github.com/Orimora-app/orimora/commit/b1bd8fb48fb0c90ccecf2d104467066b1745d40c))
* **api-keys:** show key scopes in the ownership-transfer consent UI (E7-L-1) ([a5fc242](https://github.com/Orimora-app/orimora/commit/a5fc242bb746290dea8369c7141f74665b11bbc7))
* **api:** filter v1 collection export to published docs for folder-share tokens (security) ([80c5876](https://github.com/Orimora-app/orimora/commit/80c58762d1ac9f3af2ad166a9ba88a2d9eeda433))
* **api:** reject converting a trashed document to a template (P0-5) ([fa66901](https://github.com/Orimora-app/orimora/commit/fa66901c6dbf9419246bb0802c1b65e4cac572dd))
* **attachments:** allow-list dereferenced-attachment GC for soft-delete gate ([6089bc2](https://github.com/Orimora-app/orimora/commit/6089bc2abe3e6bf56997408cce00469c0940e3e2))
* **attachments:** authorize uploads on Model A (write scope + capability + ACL) ([dc7adfa](https://github.com/Orimora-app/orimora/commit/dc7adfa7cc3986daa89b7b2e2d9fcd515df78466))
* **backlinks:** exclude soft-deleted documents from panel and link index (P0-1, P0-2) ([4a8ddb3](https://github.com/Orimora-app/orimora/commit/4a8ddb3aaf59ecc155b93f65847db1da331cb783))
* **ci:** build the release image cache-free to defeat the stale gha cache ([e69b37c](https://github.com/Orimora-app/orimora/commit/e69b37cea7934c83510e9f29bc29a0b5e2e05deb))
* **ci:** grant checks:read to the release workflow so verify-ci can read check-runs ([852cfde](https://github.com/Orimora-app/orimora/commit/852cfdeb1340dba020e7a3672b96e19495a4abd7))
* **ci:** isolate release image build cache from the poisoned shared scope ([251b45a](https://github.com/Orimora-app/orimora/commit/251b45a76640017004fd6e45dc59f6afcc8ff6d5))
* **ci:** lowercase the local scan image tag in the release workflow ([a4fb016](https://github.com/Orimora-app/orimora/commit/a4fb016d497b661243c0688768e18a180353e50d))
* **ci:** publish amd64-only — arm64/QEMU build exhausts the runner ([aad944e](https://github.com/Orimora-app/orimora/commit/aad944e61f9877d3d2ef8309bdc6b0c0337b67e7))
* **ci:** restore layer cache for the release build (no-cache OOM-killed it) ([a945a68](https://github.com/Orimora-app/orimora/commit/a945a680a6850bb7d5353e57f5ec8a3d0caa4351))
* **collab:** map schema-invalid body to 422; reject published-only tokens on RPC ([7be6edf](https://github.com/Orimora-app/orimora/commit/7be6edfe38e6a17e930cd21643f3a517c291a945))
* **collab:** never serve soft-deleted documents to the editor (P0-3) ([acdd852](https://github.com/Orimora-app/orimora/commit/acdd852e03a07d0877dbd57c903e75cde7c64e56))
* **coverage:** restore v8 coverage collection + honest thresholds (TA-13) ([af5b7ad](https://github.com/Orimora-app/orimora/commit/af5b7adc1f28869cdfec2edd33bb9b1a63b4903a))
* **doc-panel:** right panel = sidebar tone; wrap AI chips + checkpoint rows ([0640aea](https://github.com/Orimora-app/orimora/commit/0640aea7a45004027f3d62b29bb1b0d14f0405b2))
* **doc:** flush pending persist + release resize listeners on unmount (P5-N5/N6) ([c16c80d](https://github.com/Orimora-app/orimora/commit/c16c80df30c9744667f117060464aedabff7a0bd))
* **doc:** focus mode closes the right panel (without clobbering tab pref) ([ff1e6e1](https://github.com/Orimora-app/orimora/commit/ff1e6e1b849721e459d1789db7eabe7973060264))
* **doc:** keep the side-panel open/closed state across document navigation ([7fda9ae](https://github.com/Orimora-app/orimora/commit/7fda9aec9eeade1c93e2faa8a4ad9fcbc41c20fd))
* **doc:** keep title icon in the gutter; constrain required-reading to text column ([c7d84f9](https://github.com/Orimora-app/orimora/commit/c7d84f90d083a0479a82ae50fc213d3c6d1d167c))
* **docker:** drop npm from the production image (base-image undici CVE) ([637ba46](https://github.com/Orimora-app/orimora/commit/637ba46e9f8937d27d87c95ca09d799b7048d7f6))
* **doc:** L-4 derive --editor-sticky-top from the real top-bar height ([249a495](https://github.com/Orimora-app/orimora/commit/249a495e21f1afb7ad4359d7d147ae19c885e5b8))
* **doc:** mirror header structure for required-reading so it aligns with title ([b76dda3](https://github.com/Orimora-app/orimora/commit/b76dda366ef360d4054f436f2053a7f42fb34b56))
* **doc:** required-reading width tracks full-width mode + fix header override ([860b14b](https://github.com/Orimora-app/orimora/commit/860b14bf39d1f49317280666b6a801fafa5c9cb1))
* **documents:** authorize permanent trash deletion in the service (security, H-1) ([c57e39d](https://github.com/Orimora-app/orimora/commit/c57e39dbd3017041087f2ecfce4bd4bab7d5a3ce))
* **documents:** enforce per-resource authz on reorderDocument (D-1, HIGH) ([4522ccf](https://github.com/Orimora-app/orimora/commit/4522ccff9a5aac743ae7c67fc321054e7eca2bbe))
* **documents:** keep nested subtree in its parent's collection on move/reorder ([eefee8e](https://github.com/Orimora-app/orimora/commit/eefee8e989f43cf58f43c8912f67f80447dc0270))
* **documents:** stamp modifier server-side + read-filter trash/archive/sidebar (D-2, D-3) ([023e9ce](https://github.com/Orimora-app/orimora/commit/023e9ce1a6668d1a16013367dc44915cc6b25b70))
* **gamification:** atomic + race-safe awardPoints, idempotent badge bonus (PR-3) ([5c94369](https://github.com/Orimora-app/orimora/commit/5c943695a17c96438335e8ba12f472a87bde14a9))
* **gamification:** data migration to purge leaked "Expiry Test" badges (0099) ([d65cc11](https://github.com/Orimora-app/orimora/commit/d65cc116cc9dc14b53e948eafb3b75d89ed8147d))
* **gamification:** M-1 leaderboard PII + L-1 resetUserPoints atomicity ([dd61f16](https://github.com/Orimora-app/orimora/commit/dd61f16ab42eafe8c977f8cfbe6c6f7b4fe3bb8e))
* **gamification:** XpBar follows the theme + fires the level-up toast once ([185bead](https://github.com/Orimora-app/orimora/commit/185beada47e568a28d728d04649fde110bcfa285))
* **history:** audit findings — read-gate, atomic flush, robustness + audit doc ([af75f6c](https://github.com/Orimora-app/orimora/commit/af75f6c9b769826c0a2a071dc5f245db605deb29))
* **history:** audit M-2/M-3b/M-4 — GDPR export, append validation, capture visibility ([20b39b5](https://github.com/Orimora-app/orimora/commit/20b39b50908d3a5babf4f4fb63d586fcbea2817a))
* **history:** restore the rich diff view + polish the history panel ([e7c8d6c](https://github.com/Orimora-app/orimora/commit/e7c8d6c065c358bb67cec5d247b6765f9e371779))
* **mcp:** TD-5 list_documents honours collectionId in recent mode ([2527361](https://github.com/Orimora-app/orimora/commit/252736150be18c745db468b4711ccae947dca72b))
* **notify:** skip notifications for soft-deleted documents (P0-4) ([7c715a5](https://github.com/Orimora-app/orimora/commit/7c715a5ad9934aeb1f306c1268f5c162e1f1ba2b))
* **oauth:** TD-4 reuse-detection revokes only the chain, not all (user,client) ([3991206](https://github.com/Orimora-app/orimora/commit/3991206e4e341d9b6170b4dd261b1fb776e40ec6))
* **observability:** escalate swallowed infrastructure failures (H-1, Achse A) ([d8d63cd](https://github.com/Orimora-app/orimora/commit/d8d63cdbffdd9b47685bae5d305d119026e259d2))
* **prefs:** docPanelTab enum allows 'history', drops removed 'revisions' ([3ecc3c7](https://github.com/Orimora-app/orimora/commit/3ecc3c77b839249a9d3161f2504bd7636c9ad300))
* **redis:** queue offline commands under the test runner to kill the warm-up flake (TA-08) ([ab922d3](https://github.com/Orimora-app/orimora/commit/ab922d32f5173e32a3647e3a0c8c32388e424797))
* **scim:** enforce last-admin guard + credential revocation on every deactivation verb (TA-01) ([ed4bbce](https://github.com/Orimora-app/orimora/commit/ed4bbceb210b7e610c13939c7d5bcf584a005571))
* **soft-delete:** filter trashed collections/documents in readers + extend gate to collections ([2a1bd0b](https://github.com/Orimora-app/orimora/commit/2a1bd0b3c5997f980689474447811a9bff049d7e))
* **teams:** delete a team's storage files on team deletion ([3263751](https://github.com/Orimora-app/orimora/commit/32637517e056a11a5ca1e4024841440cedb05a98))
* **theme:** comment primary-button hover uses the palette accent, not blue ([7a71b70](https://github.com/Orimora-app/orimora/commit/7a71b70549d7904a52cff6e94586d498fe48d950))
* **theme:** eliminate the load FOUC (orimora palette + typography + branding) ([f5074d4](https://github.com/Orimora-app/orimora/commit/f5074d426ae0814c1cb81baf6dd14c0df8381bae))
* **theme:** replace hardcoded color fallbacks in CommentPanel with tokens ([600914a](https://github.com/Orimora-app/orimora/commit/600914aa3bc6f5ef8e08f928ad1f51179bbd2b20))
* **uploads:** authorize folder-share token reads by content reference, not documentId ([90760fa](https://github.com/Orimora-app/orimora/commit/90760fad496778c9023c54383d6f441f5aadbc86))


### Changed

* **ai:** dedup AiPanel markdown helpers into ai-insert (P2.5) ([3e770ab](https://github.com/Orimora-app/orimora/commit/3e770ab56c5bb48ad53aab33918c5dd0c9d38302))
* **ai:** extract AiAssistant reactive class + dedup SSE stream (P2.5) ([cbd490d](https://github.com/Orimora-app/orimora/commit/cbd490d0946509691d888f9909f06bb8aa691c65))
* **ai:** rewrite mermaid fences in markdownToContentNode for all paths (P5-N4) ([550b3f0](https://github.com/Orimora-app/orimora/commit/550b3f0e33ec629cef6e14f12a68d021ee213939))
* **ai:** throttle streaming preview render (P5-N2) ([1c9400d](https://github.com/Orimora-app/orimora/commit/1c9400df58452ea31d3386b50e2ee902df2a270f))
* **api-keys:** move apiKeys.setRestrictedMode DB write into the service (SoC) ([3f7bb75](https://github.com/Orimora-app/orimora/commit/3f7bb75ba26b1b7db23a2020f66dc2cb9fe149ec))
* **api:** move convertToTemplate + ai.images.generate DB writes into services (SoC) ([d92e535](https://github.com/Orimora-app/orimora/commit/d92e5357a636129457824be980dac4d8c4348040))
* **api:** roll out mapAppError to all remaining routes (M-2, hardening) ([8293f19](https://github.com/Orimora-app/orimora/commit/8293f1948c640c8954ddeb387dd998cd5d174d5b))
* **auth:** extract Bearer brute-force gates into a unit-testable module + tests (TA-04) ([44a9e16](https://github.com/Orimora-app/orimora/commit/44a9e165fc46fad22b865039ca1b5d6cb2963d2a))
* **auth:** extract serviceActorForApiKey; MCP uses it (auth-unify step 1) ([0574acd](https://github.com/Orimora-app/orimora/commit/0574acdf06c5bad365c606db12ab615821753941))
* **collab:** extract body projection + recordContentUpdate ([1b4d570](https://github.com/Orimora-app/orimora/commit/1b4d57042d259d669017caad7b77088ad770059e))
* **collab:** make persistContent the sole content writer (Stage 2.1) ([c08c98e](https://github.com/Orimora-app/orimora/commit/c08c98e9340a75babddadf69fac7e5c1ede5ed3c))
* **doc:** P5 final review — a11y + dead-code polish, streamAiChat tests ([340a88d](https://github.com/Orimora-app/orimora/commit/340a88de19003ffe46e7b59a29ec2711229a5dd4))
* **documents:** extract cleanup + breadcrumb, finishing the decomposition (step 4) ([7de9b8f](https://github.com/Orimora-app/orimora/commit/7de9b8f19f240142969ed8b9cd66b6e8424b79fb))
* **documents:** extract copy/duplicate into document-copy.ts + fix D-5 (step 3) ([24ef7db](https://github.com/Orimora-app/orimora/commit/24ef7db67359bddf50b725ef10f1520c24e59757))
* **documents:** extract read cluster into document-queries.ts (step 2) ([ba2d3a4](https://github.com/Orimora-app/orimora/commit/ba2d3a4a04d64af8ced80aa3e26d6bd3ed2ab2b3))
* **documents:** extract revision history into document-revisions.ts (M-AUDIT-1) ([93b32f5](https://github.com/Orimora-app/orimora/commit/93b32f5eb9076acf5518cb2900f557bd478b8bc8))
* **documents:** extract tree & ordering into document-tree.ts (analysis §6, step 1) ([028346a](https://github.com/Orimora-app/orimora/commit/028346a9f1c3f7ac7dbf70e7908ecd33ca4e16d5))
* **editor:** centralize side-panel + AI state in DocPanel ([2b2ddac](https://github.com/Orimora-app/orimora/commit/2b2ddac63c81e0b7d4649de056a4e3f095804bef))
* **editor:** drop duplicate apiPost, share api helpers (DRY) ([3e55cbd](https://github.com/Orimora-app/orimora/commit/3e55cbd0aae6276464015a51f694920913de516c))
* **editor:** extract debounced save into a DocumentSave manager ([1575e2f](https://github.com/Orimora-app/orimora/commit/1575e2f3b6bb6296347daaa64a13e5229da2c3b4))
* **editor:** extract keyboard + relative-time logic into tested utils ([13b265b](https://github.com/Orimora-app/orimora/commit/13b265bd7c97018c2b26f07546aeb22800199b4e))
* **editor:** extract per-document view-mode into a reactive store ([9658e63](https://github.com/Orimora-app/orimora/commit/9658e63912055731c1851ea36958cb982649c0a6))
* **editor:** extract RequiredReadingManager + share modal/form styles ([573ced0](https://github.com/Orimora-app/orimora/commit/573ced072e977dad0dc8963101eb1899b22ca65d))
* **editor:** extract revision-diff state + fetch into a reactive unit ([16986a0](https://github.com/Orimora-app/orimora/commit/16986a06099dc137388a3e5a2de0bdccbd7ffb38))
* **editor:** extract shared inline-AI popup shell (P5-N3) ([47d334f](https://github.com/Orimora-app/orimora/commit/47d334f393d3f86083eacfefab4caeee38ca4304))
* **editor:** extract the doc meta bar into &lt;DocMetaBar&gt; ([64f39f7](https://github.com/Orimora-app/orimora/commit/64f39f733278010663d915a2f522513fb053c42e))
* **editor:** share el() factory between inline AI popups (P5-N3 partial) ([cf50bba](https://github.com/Orimora-app/orimora/commit/cf50bba4eb345541f7ee4fba38c568b335662830))
* **errors:** complete the error taxonomy — classify or deliberately exclude every class (M-1) ([a140dc8](https://github.com/Orimora-app/orimora/commit/a140dc8a548d62498dfeaa76d3e0b77d7caee688))
* **errors:** rehome core error classes under the AppError taxonomy (M-1) ([5f38a2d](https://github.com/Orimora-app/orimora/commit/5f38a2d318edd1731429e35791e7b370d4076c02))
* **gamification:** decompose service.ts into 4 cohesive modules (PR-5) ([9261f75](https://github.com/Orimora-app/orimora/commit/9261f754e915b6214874b49bbe3b5ecc9b62bf42))
* **gamification:** L-2 throttle daily_active so it doesn't hit the DB per nav ([a5dc312](https://github.com/Orimora-app/orimora/commit/a5dc3124a78ad48925b84e469d1375291319dfb6))
* **gamification:** L-3 fewer award queries; I-1 move calculateStreak to config ([97f471c](https://github.com/Orimora-app/orimora/commit/97f471c30996c86248e9fc14649eaff5cbc2297a))
* **gamification:** move the leaderboard into the /home achievements hub ([861133e](https://github.com/Orimora-app/orimora/commit/861133ee1403b72a2772b99c680659196890932b))
* **history:** drop the document_revisions table (Option C, Phase 6b) ([08ead14](https://github.com/Orimora-app/orimora/commit/08ead1444aaf424593c3bd98b31628a6bb38c0b5))
* **history:** retire the old revision-snapshot system (Option C, Phase 6a) ([6fb85af](https://github.com/Orimora-app/orimora/commit/6fb85afd089c39d61a73b8c59eb777f94daadd21))
* **layout:** extract useResizablePanel into a shared ResizablePanel hook ([b51d7b0](https://github.com/Orimora-app/orimora/commit/b51d7b0396e5a0b5aa5f48485e5d5fc7375c8cc5))
* **notifications:** drop legacy preference columns (Migration B, release 2) ([e736c1a](https://github.com/Orimora-app/orimora/commit/e736c1a66c79af3bc4ca72d704dd303b3e607d08))
* **observability:** remove dead handleAppError — mapAppError is the one boundary ([0ab4c74](https://github.com/Orimora-app/orimora/commit/0ab4c741de7ef0bc00f925c9a8c346def0f7f301))
* **onboarding:** provision a team atomically in a use-case (SoC, atomicity) ([6fe33bb](https://github.com/Orimora-app/orimora/commit/6fe33bb064b4e79b2def022e0b407821dbde16d2))
* **repositories:** add notification + apiKey repositories (M-4) ([cc367c3](https://github.com/Orimora-app/orimora/commit/cc367c39e0adbe16d541be89f3cc9e059f632e9f))
* **repositories:** add teamRepository as the single `teams` write-point (M-4) ([b02c12f](https://github.com/Orimora-app/orimora/commit/b02c12f2d5b7a19f8e33d72337e2a78b3f0ebe09))
* **repositories:** route all `users` writes through userRepository (M-4) ([c7f4a0d](https://github.com/Orimora-app/orimora/commit/c7f4a0d92fcd2dd0d135259442b25744214629e7))
* **settings:** move settings/team DB writes into the teams service (SoC) ([94c887b](https://github.com/Orimora-app/orimora/commit/94c887b506f7f8a8bdabc8857431b4b431b2622e))
* **teams:** move teams.updatePreferences DB write into the service (SoC) ([c8404e2](https://github.com/Orimora-app/orimora/commit/c8404e266225353614075d6ee2c6dcfb4f9c7587))
* **uploads:** drop the owning-document lookup for token callers + fix stale comments ([afe2622](https://github.com/Orimora-app/orimora/commit/afe2622fa94bd38fa08576e50eebde94de8366fe))
* **users:** centralize email-identity normalization via normalizeEmail (C1) ([5282d5c](https://github.com/Orimora-app/orimora/commit/5282d5c3cc1bf835c05962bdc75fd6e388588a34))
* **users:** consolidate guarded JIT team-bind into userRepository.attachToTeam ([c1b4d60](https://github.com/Orimora-app/orimora/commit/c1b4d60c904814d718afd3464038bb3aef999012))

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
