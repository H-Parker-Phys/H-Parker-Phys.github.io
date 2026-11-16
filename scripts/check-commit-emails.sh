#!/usr/bin/env bash
# Commit-email check. Every author and committer email must be a GitHub
# noreply address (…@users.noreply.github.com).
#
# Usage:
#   scripts/check-commit-emails.sh --config   # check git config user.email
#   scripts/check-commit-emails.sh [range]    # check commits; default: all history
# CI passes the pushed range (e.g. "<before>..<sha>"). With no commits yet,
# the history check passes trivially.
set -euo pipefail

NOREPLY_RE='@users\.noreply\.github\.com$'
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ "${1:-}" == "--config" ]]; then
  email="$(git config user.email || true)"
  if [[ -z "$email" ]] || ! grep -Eq "$NOREPLY_RE" <<<"$email"; then
    echo "commit-email: FAIL, git user.email is not a GitHub noreply address." >&2
    echo "commit-email: set it with: git config user.email '<id>+<username>@users.noreply.github.com'" >&2
    exit 1
  fi
  echo "commit-email: OK (git config user.email is a noreply address)"
  exit 0
fi

if ! git rev-parse --verify -q HEAD >/dev/null; then
  echo "commit-email: OK (no commits yet)"
  exit 0
fi

if [[ -n "${1:-}" ]]; then
  revs=("$1")
else
  revs=(HEAD)
fi

bad="$(git log --format='%ae%n%ce' "${revs[@]}" | sort -u | grep -Ev "$NOREPLY_RE" || true)"
if [[ -n "$bad" ]]; then
  n="$(wc -l <<<"$bad" | tr -d ' ')"
  # Don't print the addresses themselves: CI logs on a public repo are public.
  echo "commit-email: FAIL, $n non-noreply author/committer email(s) in ${revs[*]}." >&2
  echo "commit-email: inspect locally with: git log --format='%h %ae %ce' ${revs[*]}" >&2
  echo "commit-email: fix with git filter-repo --mailmap before pushing." >&2
  exit 1
fi
echo "commit-email: OK (all commits in ${revs[*]} use noreply addresses)"
