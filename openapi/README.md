# OpenAPI specs — single source of truth

This directory holds the **legacy** hand-authored OpenAPI 3.0.3 spec
(`orimora-v1.yaml`, version 0.1.0). It predates the Code-First migration and is
**kept for historical reference only** — do not edit.

## SSOT decision (F-16-001)

Three OpenAPI artefacts existed in the repository:

| File                                | Source         | Version | Status                |
| ----------------------------------- | -------------- | ------- | --------------------- |
| `openapi/orimora-v1.yaml`           | hand-edited    | 3.0.3   | **deprecated** (this) |
| `docs/scripts/generate-openapi.mjs` | Code-First Zod | 3.1.0   | **canonical**         |
| `docs/public/openapi.json`          | generator out  | 3.1.0   | canonical (built)     |
| `docs/dist/openapi.json`            | build artefact | 3.1.0   | canonical (built)     |

The Code-First generator wins because:

1. Schemas are derived from the **same Zod definitions** used at runtime in the
   API route handlers — no manual sync step.
2. OpenAPI 3.1 supports proper nullable + tuple semantics.
3. CI can catch drift via `docs/scripts/check-openapi-drift.mjs`.

## Drift-check (CI)

```bash
node docs/scripts/check-openapi-drift.mjs
```

Exits non-zero if `docs/public/openapi.json` does not match what the generator
produces. To fix, re-run the generator and commit:

```bash
node docs/scripts/generate-openapi.mjs
git add docs/public/openapi.json docs/dist/openapi.json
```

## Deprecation timeline for `orimora-v1.yaml`

- **Now**: marked deprecated, no further edits accepted.
- **v0.2.0** (~2026-11): file will be moved to `archive/` or deleted entirely.
  Until then it stays in place so that external links from older blog posts
  / Stack Overflow answers do not 404.

For any new endpoints, edit **only** `docs/scripts/generate-openapi.mjs`.
