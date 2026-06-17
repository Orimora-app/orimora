> 🇬🇧 English · [🇩🇪 Deutsch](SECURITY.de.md)

# Security Policy

We take the security of Orimora and the data our users entrust to it seriously.
This document explains how to report a vulnerability and what you can expect from
us in return.

## Supported versions

Orimora is in **closed beta**. Security fixes are provided for the **latest
release on `main`** (newest tag) only; older tags are not back-ported during
beta. Run a recent version and watch releases for security updates. Dependency
advisories are gated in CI (`yarn audit` + the license/allow-list check) and
swept on a weekly schedule.

| Version                    | Supported                  |
| -------------------------- | -------------------------- |
| Latest `main` / newest tag | ✅                         |
| Older tags                 | ❌ — upgrade to the latest |

## Reporting a vulnerability

Please report security issues privately to **security@orimora.com**.

Do **not** open a public GitHub issue for security problems.

Include as much of the following as you can:

- A description of the issue and its impact.
- Steps to reproduce (proof-of-concept, affected URL/endpoint, request samples).
- The affected version / commit, and your deployment type (self-hosted vs. hosted).
- Any logs or screenshots that help us reproduce.

If you wish to encrypt your report, request our PGP key in an initial (unencrypted)
message and we will provide it.

## Our commitment (SLA)

| Stage                  | Target                                 |
| ---------------------- | -------------------------------------- |
| Acknowledgement        | within **2 business days**             |
| Triage & severity      | within **5 business days**             |
| Fix or mitigation plan | communicated after triage, by severity |
| Public disclosure      | coordinated with you after a fix ships |

We will keep you informed throughout, credit you in the release notes if you wish,
and coordinate a disclosure timeline with you.

## Safe harbor

We will not pursue or support legal action against researchers who:

- Make a good-faith effort to comply with this policy.
- Avoid privacy violations, data destruction, and service degradation.
- Only interact with accounts they own or have explicit permission to test.
- Do **not** exfiltrate, retain, or share data beyond the minimum needed to
  demonstrate the vulnerability, and delete any such data after reporting.
- Give us a reasonable time to remediate before any public disclosure.

Activity conducted consistent with this policy is considered authorized, and we
will work with you to understand and resolve the issue quickly.

## Scope

In scope:

- The Orimora application (this repository) and its API.
- Authentication, authorization, and tenant-isolation flaws.
- Injection, SSRF, RCE, and data-exposure issues.

Out of scope:

- Findings that require physical access to a user's device.
- Social engineering of Orimora staff or users.
- Denial-of-service / volumetric attacks.
- Vulnerabilities in third-party dependencies without a demonstrated impact on
  Orimora (please report those upstream, and let us know).
- Reports from automated scanners without a working proof-of-concept.

Thank you for helping keep Orimora and its users safe.
