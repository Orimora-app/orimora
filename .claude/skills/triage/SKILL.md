---
name: triage
description: Fetch open issues and pull requests, assess them against .github/TRIAGE.md, and present a batch for the maintainer to confirm. Use when the user says triage, "was liegt an", "neue Issues", "PRs durchgehen", or before a release. Proposes only — never labels, comments or closes without explicit confirmation.
---

# Triage batch

Prepare a decision-ready batch. The maintainer stays in the loop: you gather,
assess and draft — they decide, then you apply.

**The yardstick is [`.github/TRIAGE.md`](../../TRIAGE.md). Read it first**, every
time. Do not invent criteria; if the rubric does not cover a case, say so and ask.

## 1. Gather

```bash
gh issue list --state open --limit 100 \
  --json number,title,labels,author,createdAt,updatedAt,comments
gh pr list --state open --limit 100 \
  --json number,title,labels,author,createdAt,isDraft,statusCheckRollup,mergeable
```

Read the body of anything that needs assessing (`gh issue view <n> --json body`).
The issue forms are YAML with stable field ids, so the body has predictable
headings — use them rather than guessing from prose.

Untriaged means: none of `needs-triage`, `needs-info`, `accepted`, `blocked`,
`wontfix`. Sort oldest first; something waiting three weeks matters more than
today's arrival.

## 2. Assess

Per item, against the rubric: state, priority, duplicate of what, and a one-line
reason. For pull requests also check sign-off, whether an `accepted` issue
exists, and CI — in that order, stopping at the first failure.

Cross-check before proposing:

- `KNOWN_LIMITATIONS.md` and `ROADMAP.md` — may already be documented
- existing issues — duplicates are common in a beta
- the actual code, when a bug report is specific enough to verify. A confirmed
  or refuted report is worth far more than a guessed one. Say which you did.

**Security overrides everything.** Anything exploitable: do not draft a public
comment, do not restate the vector. Flag it for the private process and move on.

## 3. Present

One table, most urgent first:

| # | Title | Proposal | Priority | Why |
|---|-------|----------|----------|-----|

Below it, per item that needs one, a draft reply in the language the item was
written in. Keep drafts short and concrete — a reason, not a formula.

Then state plainly what you would apply, and stop. Wait for confirmation.

Flag separately anything you could **not** assess and why, rather than guessing a
label to make the table look complete.

## 4. Apply — only after confirmation

```bash
gh issue edit <n> --add-label "accepted,P2" --remove-label "needs-triage"
gh issue comment <n> --body-file <file>
gh issue close <n> --reason "not planned" --comment "…"
```

Apply exactly what was confirmed. If the maintainer changed a verdict, apply
theirs, not yours. Report what was applied and what failed.

## Notes

- A batch is for deciding, not for working. Implementing an `accepted` issue is
  a separate task.
- Dependabot pull requests: group them, check CI, propose merge or hold as one
  block rather than one row each.
- Never close something as a duplicate without linking the original.
- If there is nothing untriaged, say so in one line. Do not invent work.
