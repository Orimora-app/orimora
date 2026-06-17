> 🇬🇧 English · [🇩🇪 Deutsch](ROADMAP.de.md)

# Roadmap & Stability

Orimora is in **closed beta**. This page sets expectations: which features are
solid, which are still moving, and what's next. It is the public-facing
complement to the internal `PROJECT_PLAN.md`.

## Stability levels

| Level            | Meaning                                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| **stable**       | Works; API/data shape won't break without a deprecation + migration. Safe to rely on.                             |
| **beta**         | Works and is tested, but the API/UX may still change; edge cases may surface.                                     |
| **experimental** | Usable but young — expect rough edges, breaking changes, limited testing. Try it; don't bet production on it yet. |
| **preview**      | Designed/partially built; **not** generally usable yet.                                                           |
| **deprecated**   | Slated for removal; a replacement exists.                                                                         |

> Overall product status: **beta**. Even "stable" features carry the usual
> closed-beta caveat — take backups (see [BACKUP.md](BACKUP.md)).

## Feature maturity

_Initial map for the repo opening — refined as the beta progresses._

| Area                                                       | Level            | Notes                                                       |
| ---------------------------------------------------------- | ---------------- | ----------------------------------------------------------- |
| Documents, editor (TipTap), collections, tags              | **stable**       | Core.                                                       |
| Search (PostgreSQL FTS)                                    | **stable**       | Local; no egress.                                           |
| Auth: sessions, magic link, OAuth (Google/Microsoft)       | **stable**       |                                                             |
| Permissions & groups (capability + resource ACL)           | **stable**       | Two-level authz is the project's hardened core.             |
| Comments, revisions/diff, required reading                 | **stable**       | Revision-diff UX still being polished.                      |
| Backup / restore, data export (Markdown), account deletion | **stable**       | Data portability + erasure.                                 |
| REST API `/api/v1`, API keys                               | **stable**       | Versioned contract.                                         |
| Audit log (+ SIEM export)                                  | **stable**       |                                                             |
| Webhooks (outbound)                                        | **stable**       |                                                             |
| MFA (TOTP, passkeys, team-enforced), SSO (SAML/OIDC), SCIM | **beta**         | Works; validate against your IdP.                           |
| Realtime collaboration (Yjs)                               | **beta**         |                                                             |
| AI: BYO-LLM chat / smart actions, image generation         | **beta**         | Operator-configured provider; see [PRIVACY.md](PRIVACY.md). |
| MCP endpoint (AI tools over the API)                       | **beta**         | OAuth + API-key auth; same two-level authz.                 |
| Folder share + Pull-API (static-site sourcing)             | **beta**         |                                                             |
| "Send to" push endpoints (webhook / n8n)                   | **beta**         |                                                             |
| Git-mirror folder connections                              | **beta**         |                                                             |
| Gamification, storage quotas, web push                     | **beta**         |                                                             |
| Obsidian plugin (push + incremental pull)                  | **beta**         | Not yet on the Obsidian community registry.                 |
| WordPress plugin (browse-import)                           | **beta**         | v0.2.0, install from source.                                |
| n8n community node                                         | **experimental** | Not yet on the n8n registry.                                |
| Kirby plugin (browse-import)                               | **preview**      | v0.1.0; Panel UI not yet runtime-verified.                  |

## Near-term (beta)

- Stability/QA pass across WordPress / Kirby / Starlight integrations.
- AI-disclosure + "experimental/beta" labels surfaced **in the UI** (currently
  documented here + in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)).
- Revision-diff UX polish.

## Later (post-beta)

- Incremental (`updatedSince`) pull for the CMS plugins; image sideload origin
  restriction; richer mapping UIs.
- Publishing to the npm / Obsidian / n8n registries once each integration is
  validated.

## How to read breaking changes

Breaking changes to **stable** surfaces get a deprecation note + migration path
and a SemVer MAJOR bump. **beta/experimental/preview** surfaces may change within
a MINOR release — pin a version if you depend on them. See `CHANGELOG.md`.
