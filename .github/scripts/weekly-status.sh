#!/usr/bin/env bash
# Builds the weekly status issue from the issue tracker (no agent, plain `gh`).
# Opens a new `status-report` issue assigned to the maintainer and closes the
# previous one, so there is exactly one open report and one notification a week.
# See audit/2026-11-22-issue-triage-agent-design.md.
set -euo pipefail

: "${GH_REPO:?GH_REPO is not set}"
MAINTAINER="${MAINTAINER_LOGIN:-}"
DRY_RUN="${DRY_RUN:-false}"

since=$(date -u -d '7 days ago' +%Y-%m-%d 2>/dev/null || date -u -v-7d +%Y-%m-%d)
stale=$(date -u -d '14 days ago' +%Y-%m-%d 2>/dev/null || date -u -v-14d +%Y-%m-%d)
today=$(date -u +%Y-%m-%d)
week=$(date -u +%G-W%V)

# Prints "- #12 title (label, label)" lines for a search, or "- none".
list() {
	local out
	out=$(gh issue list --limit 50 --search "$1 -label:status-report" \
		--json number,title,labels \
		--jq '.[] | "- #\(.number) \(.title)" + (if (.labels | length) > 0 then " (" + ([.labels[].name] | join(", ")) + ")" else "" end)')
	if [[ -z "${out}" ]]; then echo "- none"; else echo "${out}"; fi
}
count() {
	gh issue list --limit 200 --search "$1 -label:status-report" --json number --jq 'length'
}

body=$(
	cat <<MD
Status of the issue tracker on ${today}. Generated from the tracker, nothing here is written by hand.

| | Open |
| --- | --- |
| Waiting for your triage (\`needs-triage\`) | $(count 'is:issue is:open label:needs-triage') |
| Waiting for the reporter (\`needs-info\`) | $(count 'is:issue is:open label:needs-info') |
| Accepted, not done | $(count 'is:issue is:open label:accepted') |
| Tech debt | $(count 'is:issue is:open label:tech-debt') |
| Open pull requests | $(gh pr list --limit 200 --json number --jq 'length') |

## P1, open
$(list 'is:issue is:open label:P1')

## Needs your decision
New and not yet triaged, oldest first.
$(list 'is:issue is:open label:needs-triage sort:created-asc')

## Accepted and open
$(list 'is:issue is:open label:accepted sort:created-asc')

## Blocked
$(list 'is:issue is:open label:blocked')

## Waiting for the reporter for more than 14 days
Candidates to close.
$(list "is:issue is:open label:needs-info updated:<${stale}")

## Opened in the last 7 days
$(list "is:issue created:>=${since}")

## Closed in the last 7 days
$(list "is:issue is:closed closed:>=${since}")
MD
)

if [[ "${DRY_RUN}" == "true" ]]; then
	printf '%s\n' "${body}"
	exit 0
fi

previous=$(gh issue list --state open --label status-report --json number --jq '.[].number')

args=(--title "Status ${week}" --label status-report --body "${body}")
[[ -n "${MAINTAINER}" ]] && args+=(--assignee "${MAINTAINER}")
url=$(gh issue create "${args[@]}")
echo "created ${url}"

for number in ${previous}; do
	gh issue close "${number}" --comment "Superseded by ${url}." >/dev/null
done
