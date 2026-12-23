#!/usr/bin/env bash
# Test harness for scripts/test-helpers.sh, the assertions, failure counter
# and temp-dir cleanup every other shell test harness sources. Runs in CI
# (the shell-lint job, before the harnesses that trust it) and locally; run
# it whenever the helper changes:
#   bash scripts/test-helpers-test.sh
#
# Each case runs in a CHILD bash that sources the helper itself, and the
# assertions here are about what that child printed, counted and exited
# with — a deliberately failing assertion must never be made in this shell,
# or it would count against this harness.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPERS="$HERE/test-helpers.sh"
# shellcheck source=scripts/test-helpers.sh
source "$HELPERS"

# Run stdin as a script in a child bash that has sourced the helper, with
# $W set to <work>: output in <work>/out, exit code in <work>/exit-code, and
# the child's FAILURES — if it got to the end without exiting — in
# <work>/failures.
run_child() { # <work>
  local work="$1"
  {
    echo 'set -uo pipefail'
    printf 'W=%q\n' "$work"
    printf 'source %q\n' "$HELPERS"
    cat
    # shellcheck disable=SC2016  # expands in the child, not here
    echo 'echo "$FAILURES" > "$W/failures"'
  } > "$work/child.sh"
  bash "$work/child.sh" > "$work/out" 2>&1
  echo $? > "$work/exit-code"
}

failures_of() { # <work>
  cat "$1/failures" 2> /dev/null || echo "(child did not finish)"
}

# A fixture file for the file-reading assertions.
fixture() { # <work> — writes <work>/f
  printf '%s\n' "first line" "-n starts with a dash" "axxb" "last line" \
    > "$1/f"
}

# --- expect_eq -------------------------------------------------------------

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq same same "equal values"
EOF
expect_contains "$w/out" "ok: equal values" "expect_eq: equal prints ok"
expect_eq "$(failures_of "$w")" 0 "expect_eq: equal counts nothing"

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq got want "unequal values"
EOF
expect_contains "$w/out" "FAIL: unequal values" "expect_eq: unequal fails"
expect_contains "$w/out" "expected 'want', got 'got'" \
  "expect_eq: the failure names both values"
expect_eq "$(failures_of "$w")" 1 "expect_eq: unequal counts 1"

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq a b "first miss"
expect_eq c d "second miss"
EOF
expect_eq "$(failures_of "$w")" 2 \
  "two failing assertions in a row count 2"

# --- expect_contains -------------------------------------------------------

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_contains "$W/f" "last line" "present needle"
EOF
expect_contains "$w/out" "ok: present needle" "expect_contains: hit is ok"
expect_eq "$(failures_of "$w")" 0 "expect_contains: hit counts nothing"

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_contains "$W/f" "nowhere" "absent needle"
EOF
expect_contains "$w/out" "FAIL: absent needle" \
  "expect_contains: miss fails"
expect_contains "$w/out" "    first line" \
  "expect_contains: a miss dumps the file indented"
expect_eq "$(failures_of "$w")" 1 "expect_contains: miss counts 1"

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_contains "$W/no-such-file" "anything" "missing file"
EOF
expect_contains "$w/out" "FAIL: missing file" \
  "expect_contains: a missing file fails"
expect_contains "$w/out" "(missing file)" \
  "expect_contains: ...and says the file is missing"
expect_eq "$(failures_of "$w")" 1 "expect_contains: missing file counts 1"

# The needle is a literal string, not an option or a pattern.
w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_contains "$W/f" "-n starts" "dash needle"
expect_contains "$W/f" "a.*b" "regex needle"
EOF
expect_contains "$w/out" "ok: dash needle" \
  "expect_contains: a needle starting with - is not an option"
expect_contains "$w/out" "FAIL: regex needle" \
  "expect_contains: a needle's metacharacters are literal"
expect_eq "$(failures_of "$w")" 1 "expect_contains: literal needles count"

# --- expect_not_contains ---------------------------------------------------

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_not_contains "$W/f" "nowhere" "absent needle"
EOF
expect_contains "$w/out" "ok: absent needle" \
  "expect_not_contains: absent needle is ok"
expect_eq "$(failures_of "$w")" 0 \
  "expect_not_contains: absent needle counts nothing"

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_not_contains "$W/f" "last line" "present needle"
EOF
expect_contains "$w/out" "FAIL: present needle" \
  "expect_not_contains: present needle fails"
expect_contains "$w/out" "    first line" \
  "expect_not_contains: a hit dumps the file indented"
expect_eq "$(failures_of "$w")" 1 \
  "expect_not_contains: present needle counts 1"

# The regression this helper exists for: three harnesses' copies passed
# here, vacuously, because grep on a missing file is "no match".
w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_not_contains "$W/no-such-file" "anything" "missing file"
EOF
expect_contains "$w/out" "FAIL: missing file" \
  "expect_not_contains: a missing file fails"
expect_eq "$(failures_of "$w")" 1 \
  "expect_not_contains: missing file counts 1"

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_not_contains "$W/f" "-n starts" "dash needle"
expect_not_contains "$W/f" "a.*b" "regex needle"
EOF
expect_contains "$w/out" "FAIL: dash needle" \
  "expect_not_contains: a needle starting with - is not an option"
expect_contains "$w/out" "ok: regex needle" \
  "expect_not_contains: a needle's metacharacters are literal"
expect_eq "$(failures_of "$w")" 1 \
  "expect_not_contains: literal needles count"

# --- expect_file / expect_file_absent --------------------------------------

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_file "$W/f" "file there"
expect_file_absent "$W/no-such-file" "file not there"
EOF
expect_contains "$w/out" "ok: file there" "expect_file: existing file is ok"
expect_contains "$w/out" "ok: file not there" \
  "expect_file_absent: missing file is ok"
expect_eq "$(failures_of "$w")" 0 "expect_file*: passing cases count nothing"

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_file "$W/no-such-file" "file wanted"
expect_file_absent "$W/f" "file unwanted"
EOF
expect_contains "$w/out" "FAIL: file wanted" \
  "expect_file: a missing file fails"
expect_contains "$w/out" "FAIL: file unwanted" \
  "expect_file_absent: an existing file fails"
expect_eq "$(failures_of "$w")" 2 "expect_file*: failing cases count"

# --- expect_before ---------------------------------------------------------

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_before "$W/f" "first line" "last line" "in order"
EOF
expect_contains "$w/out" "ok: in order" "expect_before: in order is ok"
expect_eq "$(failures_of "$w")" 0 "expect_before: in order counts nothing"

w="$(tmpdir)"
fixture "$w"
run_child "$w" <<'EOF'
expect_before "$W/f" "last line" "first line" "reversed"
expect_before "$W/f" "nowhere" "last line" "first absent"
expect_before "$W/f" "first line" "nowhere" "second absent"
expect_before "$W/no-such-file" "first" "last" "missing file"
EOF
expect_contains "$w/out" "FAIL: reversed" "expect_before: reversed fails"
expect_contains "$w/out" "FAIL: first absent" \
  "expect_before: an absent first needle fails"
expect_contains "$w/out" "FAIL: second absent" \
  "expect_before: an absent second needle fails"
expect_contains "$w/out" "FAIL: missing file" \
  "expect_before: a missing file fails"
expect_eq "$(failures_of "$w")" 4 "expect_before: each failure counts"

# --- tmpdir ----------------------------------------------------------------

# Harnesses call it as `x="$(tmpdir)"`, and through their own `new_work`
# style wrappers one subshell deeper; both must be gone once the child
# exits, along with the registry that tracked them.
w="$(tmpdir)"
run_child "$w" <<'EOF'
d="$(tmpdir)"
new_work() { local work; work="$(tmpdir)"; echo "$work"; }
n="$(new_work)"
printf '%s\n' "$d" "$n" "$TMP_REGISTRY" > "$W/created"
[ -d "$d" ] && [ -d "$n" ] && echo "both dirs exist during the run"
EOF
expect_contains "$w/out" "both dirs exist during the run" \
  "tmpdir: dirs exist while the harness runs"
expect_eq "$(wc -l < "$w/created")" 3 "tmpdir: the child recorded its paths"
leftovers=0
while read -r p; do
  [ -e "$p" ] && leftovers=$((leftovers + 1))
done < "$w/created"
expect_eq "$leftovers" 0 \
  "tmpdir: dirs and the registry are removed when the harness exits"

w="$(tmpdir)"
run_child "$w" <<'EOF'
d="$(tmpdir)"
printf '%s\n' "$d" "$TMP_REGISTRY" > "$W/created"
exit 1
EOF
expect_eq "$(cat "$w/exit-code")" 1 "tmpdir: the early-exit child exited 1"
leftovers=0
while read -r p; do
  [ -e "$p" ] && leftovers=$((leftovers + 1))
done < "$w/created"
expect_eq "$leftovers" 0 "tmpdir: an early exit still cleans up"

# --- finish_tests ----------------------------------------------------------

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq a a "passing"
finish_tests
echo "after finish_tests"
EOF
expect_eq "$(cat "$w/exit-code")" 0 "finish_tests: no failures exits 0"
expect_contains "$w/out" "all tests passed" \
  "finish_tests: no failures says so"
expect_not_contains "$w/out" "after finish_tests" \
  "finish_tests: ends the run"

w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq a b "one"
expect_eq c d "two"
finish_tests
EOF
expect_eq "$(cat "$w/exit-code")" 1 "finish_tests: failures exit 1"
expect_contains "$w/out" "2 test(s) FAILED" \
  "finish_tests: failures are counted in the summary"
expect_not_contains "$w/out" "all tests passed" \
  "finish_tests: failures do not claim a pass"

# dispatch-test.sh adds an on-disk tally to FAILURES just before finishing.
w="$(tmpdir)"
run_child "$w" <<'EOF'
expect_eq a b "one"
FAILURES=$((FAILURES + 2))
finish_tests
EOF
expect_eq "$(cat "$w/exit-code")" 1 \
  "finish_tests: a hand-added count fails the run"
expect_contains "$w/out" "3 test(s) FAILED" \
  "finish_tests: a hand-added count is included"

finish_tests
