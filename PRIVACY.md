> 🇬🇧 English · [🇩🇪 Deutsch](PRIVACY.de.md)

# Privacy & Data Flows (for operators)

Orimora is **self-hosted software**. When you run it, **you are the data
controller** under the GDPR for the personal data it processes; Orimora (the
project) never receives your data. This document explains, plainly, what the
software stores, what leaves your server, and what it never does — so you can
write your own privacy policy and answer your users honestly.

> This is an engineering-honest description of the software's behaviour, not a
> legal privacy policy. The in-app privacy page (`/privacy`) and the
> [DPA template](docs/src/content/docs/guides/) + subprocessors guide are the
> end-user-/operator-facing legal documents.

## What Orimora stores (on **your** infrastructure)

All of this lives in the PostgreSQL, Redis and file/S3 storage **you** provide —
never anywhere else:

- **Accounts:** email, display name, locale; passwords/tokens are stored
  **hashed** (never in clear text), secrets encrypted at rest (AES-256-GCM).
- **Content:** documents, collections, tags, comments, attachments, revisions.
- **Operational:** sessions, API keys (hashed), audit log, notification
  preferences, background-job state.

## What leaves your server — and only then

Orimora makes **no outbound network calls of its own**. Egress happens **only**
for features you configure and your users invoke:

| Egress                                                                      | When                                                                  | Where to                                                                                                                                               |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AI features** (chat, smart actions, image generation, MCP-assisted edits) | only if you configure an LLM/image provider **and** a user invokes AI | the **OpenAI-compatible endpoint you configured** (your own / your chosen provider). The relevant document content or prompt is sent to that provider. |
| **Email**                                                                   | account/magic-link, invites, notifications                            | the **SMTP server you configured**                                                                                                                     |
| **Outbound publishing** (Webhooks, Git mirror, "Send to")                   | operator/user-configured, on publish/send                             | the **endpoints/repositories you configured**                                                                                                          |
| **SSO / SCIM**                                                              | if you enable them                                                    | the **identity provider you configured**                                                                                                               |
| **Error tracking** (optional, **off by default**)                           | unexpected 5xx errors, only if you set `SENTRY_DSN`                   | **your** Sentry/GlitchTip. Payloads are **scrubbed** (emails/tokens redacted); routine 4xx is never sent.                                              |

There is **no full-text search egress** — search is local PostgreSQL FTS. There
is **no background indexing / embedding** that ships content out.

## What Orimora never does

- **No telemetry. No phone-home. No analytics.** Orimora sends **nothing** to the
  Orimora project or any third party of ours — there is no usage tracking, no
  remote logging, no "check for updates" beacon. (Verified: the codebase contains
  no analytics SDK or tracking script.)
- **No tracking cookies.** Only functional cookies: the session cookie
  (HTTP-only, Secure, SameSite=Lax) and a locale cookie. No consent banner is
  required for these.

## Logging

Structured logs **never contain PII or secrets** — no raw emails, tokens,
session IDs, provider keys or document content; only IDs and hashes (project rule
M-7). You control log retention on your own infrastructure.

## Retention & deletion

- **Soft delete** (trash) is recoverable until a cleanup job purges it; audit-log
  and outbound-delivery logs have configurable retention (`*_RETENTION_DAYS`).
- **Hard erasure:** account/data deletion is an explicit path
  (`services/account-deletion.ts`) that removes or anonymises personal data —
  not just a soft delete.

## Data-subject rights (you can fulfil DSARs)

- **Export / portability:** per-user export, plus collection/team export, in open
  **Markdown** (no lock-in). Audit-log export for compliance archives.
- **Erasure:** the account-deletion path above.
- **Access/rectification:** users edit their own profile/content; admins via the
  team settings + audit trail.

## Subprocessors

From Orimora's side: **none** — it is software you run. The LLM/image provider,
SMTP, error-tracking and object-storage services **you** choose are **your**
subprocessors; list them in your own privacy policy. See the
**DPA template** and **subprocessors** guides in the docs to get started.

## AI disclosure (important)

If you enable AI: **document content and prompts are sent to the model provider
you configured.** Make this clear to your users in your own privacy policy, and
choose a provider whose data-handling you trust (e.g. one that does not train on
your data). Orimora does not add, broker, or proxy any AI provider of its own.

---

_Questions about the software's data behaviour: open a discussion, or for security-
sensitive matters see [SECURITY.md](SECURITY.md)._
