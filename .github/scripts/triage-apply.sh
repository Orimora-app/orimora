#!/usr/bin/env bash
# The ONLY write path of the triage agent (see
# audit/2026-11-22-issue-triage-agent-design.md).
#
# The agent reads untrusted issue text, so it gets no general write tool. It
# may call this script, and the script decides what is allowed:
#
#   triage-apply.sh label   <label> [<label> ...]   add labels from the allowlist
#   triage-apply.sh comment <file>                  post ONE comment from a file
#
# The issue is fixed by TRIAGE_ISSUE_NUMBER (set by the workflow from the
# event), never by an argument: the agent cannot point the script at another
# issue. Labels that carry a decision (`accepted`, `P1`, `wontfix`, …) are not
# on the list; those stay with the maintainer.
set -euo pipefail

: "${TRIAGE_ISSUE_NUMBER:?TRIAGE_ISSUE_NUMBER is not set}"
: "${GH_REPO:?GH_REPO is not set}"

if ! [[ "${TRIAGE_ISSUE_NUMBER}" =~ ^[0-9]+$ ]]; then
	echo "refused: issue number is not numeric" >&2
	exit 2
fi

ALLOWED_LABELS=(
	bug enhancement documentation question duplicate
	needs-info tech-debt
	P2 P3
	'area: editor' 'area: mcp' 'area: api' 'area: auth' 'area: self-hosting'
	'area: plugins' 'area: publishing' 'area: docs' 'area: ui'
)
MAX_COMMENT_BYTES=6000
MARKER='<!-- orimora-triage -->'

is_allowed() {
	local candidate="$1" allowed
	for allowed in "${ALLOWED_LABELS[@]}"; do
		[[ "${candidate}" == "${allowed}" ]] && return 0
	done
	return 1
}

cmd="${1:-}"
shift || true

case "${cmd}" in
	label)
		[[ $# -ge 1 ]] || { echo "usage: triage-apply.sh label <label>..." >&2; exit 2; }
		[[ $# -le 6 ]] || { echo "refused: more than 6 labels" >&2; exit 2; }
		for label in "$@"; do
			if ! is_allowed "${label}"; then
				echo "refused: label '${label}' is not on the triage allowlist" >&2
				exit 2
			fi
		done
		args=()
		for label in "$@"; do args+=(--add-label "${label}"); done
		gh issue edit "${TRIAGE_ISSUE_NUMBER}" "${args[@]}" >/dev/null
		echo "labels added: $*"
		;;
	comment)
		file="${1:-}"
		[[ -f "${file}" ]] || { echo "usage: triage-apply.sh comment <file>" >&2; exit 2; }
		size=$(wc -c <"${file}")
		if [[ "${size}" -gt "${MAX_COMMENT_BYTES}" ]]; then
			echo "refused: comment is ${size} bytes, limit ${MAX_COMMENT_BYTES}" >&2
			exit 2
		fi
		# One triage comment per issue: a second call is refused, so a
		# manipulated run cannot flood the thread.
		existing=$(gh issue view "${TRIAGE_ISSUE_NUMBER}" --json comments \
			--jq "[.comments[] | select(.body | contains(\"${MARKER}\"))] | length")
		if [[ "${existing}" != "0" ]]; then
			echo "refused: this issue already has a triage comment" >&2
			exit 2
		fi
		# Mentions would notify people the reporter chose; a code span does not.
		body=$(sed -E 's/@([A-Za-z0-9_-]+)/`@\1`/g' "${file}")
		printf '%s\n\n%s\n' "${body}" "${MARKER}" |
			gh issue comment "${TRIAGE_ISSUE_NUMBER}" --body-file - >/dev/null
		echo "comment posted"
		;;
	*)
		echo "usage: triage-apply.sh label <label>... | comment <file>" >&2
		exit 2
		;;
esac
