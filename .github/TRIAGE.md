# Triage

How incoming issues and pull requests are assessed. Public on purpose: if your
report is going to be labelled and prioritised, you should be able to see by
which yardstick.

Maintained by a very small team. Triage happens in **batches, roughly weekly** —
not continuously. A quiet issue has not been ignored, it is waiting for the next
pass.

## State labels — exactly one per item

| Label          | Meaning                                                      |
| -------------- | ------------------------------------------------------------ |
| `needs-triage` | Arrived, not yet assessed. Set automatically, removed by us. |
| `needs-info`   | We asked something and are waiting for the reporter.         |
| `accepted`     | Understood and agreed. Free to pick up, will be built.       |
| `blocked`      | Agreed, but waiting on something else (upstream, decision).  |
| `wontfix`      | Deliberately not doing this. Always with a reason.           |

An item with none of these has not been through triage yet.

## Priority

| Label | Applies when                                                         |
| ----- | -------------------------------------------------------------------- |
| `P1`  | Data loss, security impact, or the app is unusable. Drop other work. |
| `P2`  | Noticeably broken, but there is a workaround. Next batch.            |
| `P3`  | Annoyance, polish, nice-to-have. Whenever it fits.                   |

Priority describes **impact on users**, not how interesting the problem is. A
one-line fix for data loss is P1; an elegant refactor is not P2 because it is
elegant.

## Assessing an issue

1. **Security?** Anything exploitable never gets discussed in public. Do not
   confirm details in a comment — move it to the security process
   ([SECURITY.md](../SECURITY.md)) and answer the reporter privately. This
   overrides every other rule here.
2. **Duplicate?** Link the original, close the newer one, keep the better
   description.
3. **Already known?** Check `KNOWN_LIMITATIONS.md` and `ROADMAP.md` — the
   behaviour may be documented or a feature still marked `beta`/`preview`.
4. **Reproducible?** A bug without version, deployment type and steps is
   `needs-info`, not a bug. Ask once, concretely.
5. **In scope?** Orimora is self-hosted and not a SaaS. Requests that only make
   sense for a hosted product are out of scope — say so plainly and kindly.
6. Set state + priority.

## Assessing a pull request

Additionally, in this order — stop at the first that fails:

1. **Sign-off present?** The DCO workflow decides this, not a human reading.
   Without it the contribution cannot be merged; point to `CONTRIBUTING.md`.
2. **Is there an agreed issue?** For anything beyond a typo or a doc fix, an
   `accepted` issue should exist. If not, that conversation comes before the
   code review — reviewing first and rejecting afterwards wastes everyone's time.
3. **CI green?** Do not review a red pipeline; ask for it to be fixed.
4. **Does it match the conventions?** Tests for new behaviour, EN **and** DE
   messages for user-facing strings, 375px for UI. `CLAUDE.md` in the touched
   directory is the reference.
5. Only then: review the code itself.

Dependabot pull requests skip steps 1 and 2.

## Answering

- **Fast and clear beats polite and silent.** A "no, and here is why" within a
  week is better than three weeks of nothing.
- Every `wontfix` gets a reason. "Out of scope" alone is not a reason.
- Never let a contributor guess where they stand. The state label is the answer.
- German is fine — several people here write German. Answer in the language the
  issue was written in.

## Note for agent-assisted triage

This file is the yardstick when Claude prepares a triage batch (see the
`triage` skill). The agent proposes: state, priority, duplicates, a draft reply.
**It never applies anything on its own** — labels, comments and closes happen
only after the maintainer has confirmed the batch. Security reports are never
summarised into a public comment.
