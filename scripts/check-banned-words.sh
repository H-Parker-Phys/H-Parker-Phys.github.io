#!/usr/bin/env bash
# Banned-words grep. Fails if any banned term appears in the repo's files
# (tracked plus untracked-but-not-ignored) or in the extra paths given.
#
# The list itself is never committed:
#   - locally it is read from ../research/banned-words.txt (outside the repo);
#   - in CI it comes from the BANNED_WORDS Actions secret, written to a temp
#     file and passed in via BANNED_WORDS_FILE.
# Matching is case-insensitive, whole-word, fixed-string. Output names only
# file:line, never the matched term, so CI logs don't leak the list.
#
# Usage: scripts/check-banned-words.sh [extra paths, e.g. dist]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIST="${BANNED_WORDS_FILE:-$ROOT/../research/banned-words.txt}"

if [[ ! -s "$LIST" ]]; then
  echo "banned-words: list not found or empty at BANNED_WORDS_FILE / ../research/banned-words.txt" >&2
  echo "banned-words: refusing to pass without a list." >&2
  exit 2
fi

# Normalise the list: strip comments, CRs, surrounding whitespace, blanks.
PATTERNS="$(mktemp)"
FILES="$(mktemp)"
HITS="$(mktemp)"
trap 'rm -f "$PATTERNS" "$FILES" "$HITS"' EXIT
sed -e 's/\r$//' -e '/^[[:space:]]*#/d' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' "$LIST" > "$PATTERNS"
COUNT="$(wc -l < "$PATTERNS" | tr -d ' ')"
if [[ "$COUNT" -eq 0 ]]; then
  echo "banned-words: list has no terms; refusing to pass." >&2
  exit 2
fi

cd "$ROOT"
# Repo files, minus generated files that only hold registry metadata
# (version strings in the lockfile collide with IP-prefix terms).
git ls-files -z --cached --others --exclude-standard \
  | tr '\0' '\n' \
  | grep -v -E '^(package-lock\.json|public/fonts/.*\.woff2)$' \
  | while IFS= read -r f; do [[ -f "$f" ]] && printf '%s\n' "$f"; done > "$FILES" || true
for extra in "$@"; do
  if [[ -e "$extra" ]]; then find "$extra" -type f >> "$FILES"; fi
done

STATUS=0
while IFS= read -r f; do
  # -I skips binaries; -n gives line numbers; cut drops the matched content.
  if grep -I -n -i -w -F -f "$PATTERNS" -- "$f" 2>/dev/null | cut -d: -f1 | sed "s|^|$f:|" >> "$HITS"; then :; fi
done < "$FILES"

if [[ -s "$HITS" ]]; then
  echo "banned-words: FAIL, banned term(s) found at:" >&2
  sort -u "$HITS" >&2
  STATUS=1
else
  echo "banned-words: OK ($COUNT terms, $(wc -l < "$FILES" | tr -d ' ') files scanned)"
fi
exit "$STATUS"
