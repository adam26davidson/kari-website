#!/usr/bin/env bash
# Shared assertions, failure counter and temp-dir cleanup for the repo's
# shell test harnesses (automation/*-test.sh, scripts/*-test.sh). SOURCED,
# never run: each harness sources it right after computing HERE,
#   # shellcheck source=scripts/test-helpers.sh
#   source "$HERE/../scripts/test-helpers.sh"   # from automation/
#   source "$HERE/test-helpers.sh"              # from scripts/
# and ends with finish_tests. A new harness sources this rather than
# copying the helpers — the copies drifted apart while there were seven.
#
# Expects the harness to have run `set -uo pipefail` first (no -e: one
# failing assertion must not stop the rest). Defines FAILURES and
# TMP_REGISTRY and installs an EXIT trap; a harness must not set its own
# EXIT trap, which would replace the cleanup. Its scratch/fixture helpers
# (new_work, new_repo, run_*, wait_for, count) stay in the harness.
#
# Tested by scripts/test-helpers-test.sh.

FAILURES=0

# Temp dirs are recorded in a file rather than in a shell array because
# the helpers that create them are called as `x="$(new_repo)"` — a command
# substitution runs in a subshell, so an array append inside one is lost
# the moment it returns, and the dirs would outlive the run. Subshells do
# not inherit the EXIT trap, so only the harness's own exit cleans up.
TMP_REGISTRY="$(mktemp)"
test_helpers_cleanup() {
  local d
  while read -r d; do
    [ -n "$d" ] && rm -rf "$d"
  done < "$TMP_REGISTRY"
  rm -f "$TMP_REGISTRY"
}
trap test_helpers_cleanup EXIT

tmpdir() { # → a fresh temp dir, removed when the harness exits
  local d
  d="$(mktemp -d)"
  echo "$d" >> "$TMP_REGISTRY"
  echo "$d"
}

expect_eq() { # <actual> <expected> <test-name>
  if [ "$1" = "$2" ]; then
    echo "ok: $3"
  else
    echo "FAIL: $3 — expected '$2', got '$1'"
    FAILURES=$((FAILURES + 1))
  fi
}

# Needles are literal strings (grep -F --), so one may start with `-` or
# hold regex metacharacters.
expect_contains() { # <file> <needle> <test-name>
  if grep -qF -- "$2" "$1" 2> /dev/null; then
    echo "ok: $3"
  else
    echo "FAIL: $3 — no '$2' in $1:"
    sed 's/^/    /' "$1" 2> /dev/null || echo "    (missing file)"
    FAILURES=$((FAILURES + 1))
  fi
}

# A missing file is a failure, not an absence: otherwise every
# expect_not_contains passes for free on a run that wrote nothing.
expect_not_contains() { # <file> <needle> <test-name>
  if [ ! -e "$1" ]; then
    echo "FAIL: $3 — expected file $1 (cannot assert '$2' is absent)"
    FAILURES=$((FAILURES + 1))
  elif grep -qF -- "$2" "$1" 2> /dev/null; then
    echo "FAIL: $3 — unexpected '$2' in $1:"
    sed 's/^/    /' "$1" 2> /dev/null
    FAILURES=$((FAILURES + 1))
  else
    echo "ok: $3"
  fi
}

expect_file() { # <path> <test-name>
  if [ -e "$1" ]; then
    echo "ok: $2"
  else
    echo "FAIL: $2 — expected file $1"
    FAILURES=$((FAILURES + 1))
  fi
}

expect_file_absent() { # <path> <test-name>
  if [ -e "$1" ]; then
    echo "FAIL: $2 — unexpected file $1"
    FAILURES=$((FAILURES + 1))
  else
    echo "ok: $2"
  fi
}

# Both needles present, and the first line holding <first> comes before
# the first line holding <second>.
expect_before() { # <file> <first> <second> <test-name>
  local a b
  a="$(grep -nF -- "$2" "$1" 2> /dev/null | head -1 | cut -d: -f1)"
  b="$(grep -nF -- "$3" "$1" 2> /dev/null | head -1 | cut -d: -f1)"
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then
    echo "ok: $4"
  else
    echo "FAIL: $4 — '$2' does not precede '$3' in $1:"
    sed 's/^/    /' "$1" 2> /dev/null || echo "    (missing file)"
    FAILURES=$((FAILURES + 1))
  fi
}

# The harness's last line: print the summary and exit 1 if anything
# failed, 0 otherwise. Whatever FAILURES holds counts, including a tally a
# harness added to it by hand just before.
finish_tests() {
  echo
  if [ "$FAILURES" -gt 0 ]; then
    echo "$FAILURES test(s) FAILED"
    exit 1
  fi
  echo "all tests passed"
  exit 0
}
