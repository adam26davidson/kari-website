#!/usr/bin/env bash
# Test harness for scripts/lint-workflows.sh. CI runs it in the shell-lint
# job alongside the real lint; run it locally whenever the script changes:
#   bash scripts/lint-workflows-test.sh
#
# Each case builds a throwaway "repo" holding only .github/workflows and the
# script, then runs the real script against stub `yq`/`docker`/`actionlint`
# on a PATH holding only those stubs. The stubs log what the script invoked
# and — for the YAML→JSON step — do a real conversion, so the assertions are
# about the script's own logic: which tool it reaches for, and which jobs it
# flags. No image pulls, no network. Needs jq plus one YAML→JSON backend
# (python3 + PyYAML, or a real mikefarah yq); see the probe below.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/test-helpers.sh
source "$HERE/test-helpers.sh"
LINT="$HERE/lint-workflows.sh"

# The lint script chooses each tool with `command -v`, so anything the
# ambient PATH happens to carry would quietly replace a stub — and the tools
# whose docker fallback the cases below assert on (yq, shellcheck) are
# exactly the ones a GitHub runner preinstalls. So the script runs with a
# PATH holding the case's stub dir and this: symlinks to the handful of
# utilities the script and the stubs call, and nothing else. `jq` is here
# rather than in every stub dir because only one case wants a broken one,
# and its stub dir comes first. Built first of all: the YAML→JSON probe
# below runs under this same PATH.
#
# THE ALLOWED-COMMAND LIST. When the lint (or a stub) starts calling a new
# external utility, add it here — anything missing is caught by the
# command_not_found_handle guard below, which fails the case and names this
# list (#357, #385).
CORE_BIN_CMDS=(bash dirname find grep jq sort)
CORE_BIN="$(tmpdir)"
for cmd in "${CORE_BIN_CMDS[@]}"; do
  cmd_path="$(command -v "$cmd")" || {
    echo "this harness needs $cmd on PATH" >&2
    exit 1
  }
  ln -s "$cmd_path" "$CORE_BIN/$cmd"
done

# The guard. The lint has no `set -e`, so a command missing from the PATH
# above is not a failure on its own: a bare `command not found` lands in one
# case's output, and if the result was unused the case passes regardless.
# Every bash the lint starts — itself, its subshells, the stubs — sources
# $BASH_ENV first, and bash calls command_not_found_handle in place of the
# missing command, so the handler records each one for run_lint to fail on.
# A tool the lint probes with `command -v` (actionlint, shellcheck, yq,
# docker) is never executed when absent, so it never reaches the handler.
MISSING_GUARD="$(tmpdir)/guard"
cat > "$MISSING_GUARD" <<'EOF'
command_not_found_handle() {
  echo "$1" >> "$MISSING_LOG"
  echo "harness: $1: not on the lint's PATH" >&2
  return 127
}
EOF

# --- YAML→JSON, for the stubs ----------------------------------------------
# The stubs standing in for yq do a real conversion, so the assertions stay
# about the script's logic rather than a canned fixture. Two backends can
# do it, and either is enough: python3 + PyYAML (the usual local answer) or
# a real mikefarah yq (what GitHub runners preinstall — where PyYAML is not
# guaranteed, which is what kept this harness out of CI). Each is probed by
# actually converting a sample rather than by its version string, because
# `yq` is also the name of an unrelated jq wrapper taking different flags,
# and under $CORE_BIN — the same stripped PATH run_lint hands the script, so
# that a backend which only works under the ambient PATH is rejected here
# rather than dying inside every stub. The backend is baked in by absolute
# path, with shims resolved to the tool behind them.
HELPER_DIR="$(tmpdir)"
YAML2JSON="$HELPER_DIR/yaml2json" # <file>, or YAML on stdin
export YAML2JSON

write_backend() { # <python3|yq> — the converter, or 1 if the tool is absent
  local tool
  tool="$(command -v "$1")" || return 1
  case "$1" in
    python3)
      # pyenv/asdf/nix install a wrapper script under this name that
      # consults other PATH entries before exec'ing the interpreter; baking
      # the wrapper's path in would break it under the stripped PATH.
      # sys.executable is the interpreter the wrapper leads to, so the
      # PyYAML the probe below finds is the one that will be imported.
      tool="$("$tool" -c 'import sys; print(sys.executable)' 2> /dev/null)"
      [ -n "$tool" ] || return 1
      cat > "$YAML2JSON" <<EOF
#!/usr/bin/env bash
"$tool" -c 'import json,sys,yaml
json.dump(yaml.safe_load(open(sys.argv[1]) if len(sys.argv) > 1
                         else sys.stdin), sys.stdout)' "\$@"
EOF
      ;;
    yq)
      cat > "$YAML2JSON" <<EOF
#!/usr/bin/env bash
"$tool" -o=json '.' "\${1:--}"
EOF
      ;;
  esac
}

backend_works() { # both call shapes have to work: the yq stub is handed a
  # file, the docker stub is piped stdin. Run under $CORE_BIN, exactly as
  # the stubs will: a backend that resolves only under the ambient PATH
  # fails here and falls through to the next one, or to the error below,
  # instead of turning every case into a bogus "could not be parsed as YAML".
  local sample="$HELPER_DIR/probe.yml" want='{"jobs":{"a":{"t":3}}}' got
  printf 'jobs:\n  a:\n    t: 3\n' > "$sample"
  got="$(PATH="$CORE_BIN" "$YAML2JSON" "$sample" 2> /dev/null \
    | jq -cS . 2> /dev/null)"
  [ "$got" = "$want" ] || return 1
  got="$(PATH="$CORE_BIN" "$YAML2JSON" < "$sample" 2> /dev/null \
    | jq -cS . 2> /dev/null)"
  [ "$got" = "$want" ]
}

for backend in python3 yq; do
  rm -f "$YAML2JSON"
  write_backend "$backend" || continue
  chmod +x "$YAML2JSON"
  backend_works && break
done
backend_works || {
  echo "this harness needs a YAML→JSON converter: either python3 with" \
    "PyYAML (python3 -c 'import yaml') or mikefarah yq v4 on PATH" >&2
  exit 1
}

# Stubs. `yq` converts the file it is handed; `docker` logs its argv and,
# when it is standing in for yq, converts stdin the same way; `actionlint`
# and `shellcheck` are no-ops that can be told to fail.
# STUB_ACTIONLINT_EXIT / STUB_SHELLCHECK_EXIT control the exit code of
# whichever actionlint/shellcheck the script picked; STUB_YQ_IMAGE_EXIT makes
# the yq image fail to start (docker's 125) without converting anything.
# STUB_YQ_VERSION replaces what the local yq's `--version` prints.
STUB_BIN="$(tmpdir)"
# `--version` answers like mikefarah's and is not logged: the lint asks it
# before trusting a local yq, and the log records only real conversions.
cat > "$STUB_BIN/yq" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = --version ]; then
  current="yq (https://github.com/mikefarah/yq/) version v4.44.3"
  echo "${STUB_YQ_VERSION:-$current}"
  exit 0
fi
echo "yq $*" >> "$STUB_LOG"
"$YAML2JSON" "${@: -1}"
EOF
cat > "$STUB_BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *mikefarah/yq*)
    [ -n "${STUB_YQ_IMAGE_EXIT:-}" ] && exit "$STUB_YQ_IMAGE_EXIT"
    "$YAML2JSON"
    ;;
  *actionlint*)
    exit "${STUB_ACTIONLINT_EXIT:-0}"
    ;;
  *koalaman/shellcheck*)
    exit "${STUB_SHELLCHECK_EXIT:-0}"
    ;;
esac
EOF
cat > "$STUB_BIN/actionlint" <<'EOF'
#!/usr/bin/env bash
echo "actionlint $*" >> "$STUB_LOG"
exit "${STUB_ACTIONLINT_EXIT:-0}"
EOF
cat > "$STUB_BIN/shellcheck" <<'EOF'
#!/usr/bin/env bash
echo "shellcheck $*" >> "$STUB_LOG"
exit "${STUB_SHELLCHECK_EXIT:-0}"
EOF
chmod +x "$STUB_BIN/yq" "$STUB_BIN/docker" "$STUB_BIN/actionlint" \
  "$STUB_BIN/shellcheck"

# A stub dir without `yq`, to exercise the docker fallback for the parse,
# and one without a local `actionlint`/`shellcheck`, which is the normal
# case: neither is packaged for most machines.
NO_YQ_BIN="$(tmpdir)"
cp "$STUB_BIN/docker" "$STUB_BIN/actionlint" "$NO_YQ_BIN/"
chmod +x "$NO_YQ_BIN/docker" "$NO_YQ_BIN/actionlint"

# A stub dir whose `jq` fails, for the case below: a check that cannot run
# must fail the lint instead of reporting nothing to fix.
BROKEN_JQ_BIN="$(tmpdir)"
cp "$STUB_BIN/docker" "$STUB_BIN/yq" "$BROKEN_JQ_BIN/"
cat > "$BROKEN_JQ_BIN/jq" <<'EOF'
#!/usr/bin/env bash
echo "jq: stub failure" >&2
exit 3
EOF
chmod +x "$BROKEN_JQ_BIN/docker" "$BROKEN_JQ_BIN/yq" "$BROKEN_JQ_BIN/jq"

# Docker and nothing else: every tool has to come from its image.
DOCKER_ONLY_BIN="$(tmpdir)"
cp "$STUB_BIN/docker" "$DOCKER_ONLY_BIN/"
chmod +x "$DOCKER_ONLY_BIN/docker"

NO_ACTIONLINT_BIN="$(tmpdir)"
cp "$STUB_BIN/docker" "$STUB_BIN/yq" "$NO_ACTIONLINT_BIN/"
chmod +x "$NO_ACTIONLINT_BIN/docker" "$NO_ACTIONLINT_BIN/yq"

# A stub dir with every tool installed except docker, for the --images cases
# below: forcing the pins on a machine with no docker has to fail loudly
# rather than fall back to the local binaries the flag exists to bypass.
NO_DOCKER_BIN="$(tmpdir)"
cp "$STUB_BIN/yq" "$STUB_BIN/actionlint" "$STUB_BIN/shellcheck" \
  "$NO_DOCKER_BIN/"
chmod +x "$NO_DOCKER_BIN/yq" "$NO_DOCKER_BIN/actionlint" \
  "$NO_DOCKER_BIN/shellcheck"

# A `docker` that is installed but cannot reach its daemon — a container or
# remote session with the CLI and no socket (#486). Every command fails the
# way the real CLI does there, `docker info` included.
NO_DAEMON_BIN="$(tmpdir)"
cat > "$NO_DAEMON_BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock." \
  "Is the docker daemon running?" >&2
exit 1
EOF
chmod +x "$NO_DAEMON_BIN/docker"

# Every tool installed locally, docker without a daemon: nothing needs it.
ALL_LOCAL_NO_DAEMON_BIN="$(tmpdir)"
cp "$NO_DAEMON_BIN/docker" "$STUB_BIN/yq" "$STUB_BIN/actionlint" \
  "$STUB_BIN/shellcheck" "$ALL_LOCAL_NO_DAEMON_BIN/"
chmod +x "$ALL_LOCAL_NO_DAEMON_BIN"/*

# The unrelated jq-wrapper `yq` (python's), which shares the name and
# rejects mikefarah's flags, with everything else installed and working.
WRONG_YQ_BIN="$(tmpdir)"
cp "$STUB_BIN/docker" "$STUB_BIN/actionlint" "$STUB_BIN/shellcheck" \
  "$WRONG_YQ_BIN/"
cat > "$WRONG_YQ_BIN/yq" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = --version ]; then
  echo "yq 3.4.3"
  exit 0
fi
echo "yq $*" >> "$STUB_LOG"
echo "yq: error: unrecognized arguments: -o=json" >&2
exit 2
EOF
chmod +x "$WRONG_YQ_BIN"/*

# No docker and no tools at all: nothing with an image fallback can run.
EMPTY_BIN="$(tmpdir)"

new_repo() {
  local repo
  repo="$(tmpdir)"
  mkdir -p "$repo/scripts" "$repo/.github/workflows"
  cp "$LINT" "$repo/scripts/lint-workflows.sh"
  chmod +x "$repo/scripts/lint-workflows.sh"
  : > "$repo/stub.log"
  echo "$repo"
}

run_lint() { # <repo> [args...] — stdout+stderr in <repo>/out
  local repo="$1" missing
  shift
  : > "$repo/missing.log"
  STUB_LOG="$repo/stub.log" MISSING_LOG="$repo/missing.log" \
    BASH_ENV="$MISSING_GUARD" \
    PATH="${STUB_PATH:-$NO_ACTIONLINT_BIN}:$CORE_BIN" \
    bash "$repo/scripts/lint-workflows.sh" "$@" > "$repo/out" 2>&1
  echo $? > "$repo/exit-code"
  # Set only by the case that proves this guard fires.
  [ -n "${EXPECT_MISSING:-}" ] && return
  if [ -s "$repo/missing.log" ]; then
    missing="$(sort -u "$repo/missing.log" | tr '\n' ' ')"
    echo "FAIL: the lint called ${missing}which the harness does not put" \
      "on its PATH. It runs on stubs plus: ${CORE_BIN_CMDS[*]} — add the" \
      "command to CORE_BIN_CMDS in scripts/lint-workflows-test.sh."
    FAILURES=$((FAILURES + 1))
  fi
}

# Which copy of each tool a run used — the PATH one or the pinned image —
# is asserted through this one table, so the two branches cannot drift
# apart: #352 had to add a `-x` that only one of them had been checked for.
# A row is the tool, how its pin appears in the docker stub's log, and the
# flags every invocation must carry whichever copy runs.
TOOLS=(actionlint shellcheck yq)
tool_row() { # <tool> — sets $image and $flags
  case "$1" in
    actionlint) image="rhysd/actionlint:" flags="-color" ;;
    shellcheck) image="koalaman/shellcheck:" flags="-x" ;;
    yq) image="mikefarah/yq:" flags="-o=json" ;;
  esac
}

expect_tool() { # <repo> <tool> <image|local> <test-name>
  local log="$1/stub.log" tool="$2" want="$3" name="$4" image flags flag
  local local_runs image_runs runs other
  tool_row "$tool"
  local_runs="$(grep "^$tool " "$log")"
  image_runs="$(grep '^docker ' "$log" | grep -F -- "$image")"
  if [ "$want" = image ]; then
    runs="$image_runs" other="$local_runs"
  else
    runs="$local_runs" other="$image_runs"
  fi
  expect_eq "$([ -n "$runs" ] && echo ran)" ran \
    "$name: $tool runs from its $want copy"
  expect_eq "$other" "" "$name: $tool runs from no other copy"
  for flag in $flags; do
    expect_eq "$(grep -vF -- " $flag" <<< "$runs")" "" \
      "$name: every $tool run passes $flag"
  done
}

# A workflow whose every job is well-formed, used as the "clean" baseline.
good_workflow() { # <repo> <name>
  cat > "$1/.github/workflows/$2.yml" <<'EOF'
name: Good
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - run: echo build
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: echo test
EOF
}

# 1. Clean repo: both checks run and the script succeeds.
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "clean workflows exit 0"
expect_contains "$r/out" "actionlint" "clean run names the actionlint check"
expect_contains "$r/out" "2 jobs" "clean run reports how many jobs it checked"

# 2. A job with no timeout-minutes is named, with its file, and fails.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - run: echo build
  deploy:
    runs-on: ubuntu-latest
    steps:
      - run: echo deploy
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "missing timeout-minutes exits non-zero"
expect_contains "$r/out" "deploy" "missing timeout-minutes names the job"
expect_contains "$r/out" ".github/workflows/ci.yml" \
  "missing timeout-minutes names the file"
expect_not_contains "$r/out" "build:" "the job that is fine is not flagged"

# 3. Non-positive and non-integer values are rejected too — a timeout of 0
#    or "10" (a string) would be a workflow-parse failure at runtime.
# The last value is a workflow expression on purpose, not an expansion.
# shellcheck disable=SC2016
for bad in '0' '-5' '"10"' '2.5' '${{ inputs.t }}'; do
  r="$(new_repo)"
  cat > "$r/.github/workflows/ci.yml" <<EOF
name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: $bad
    steps:
      - run: echo build
EOF
  run_lint "$r"
  expect_not_contains "$r/exit-code" "0" "timeout-minutes: $bad exits non-zero"
  expect_contains "$r/out" "positive integer" \
    "timeout-minutes: $bad explains the requirement"
done

# 4. A step-level timeout does not satisfy the job-level requirement (the
#    naive grep-for-the-word check would pass this).
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo build
        timeout-minutes: 3
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" \
  "a step-level timeout does not satisfy the check"
expect_contains "$r/out" "build" "step-level-only timeout names the job"

# 5. Jobs that call a reusable workflow are exempt: Actions rejects
#    timeout-minutes on them, so requiring it would be unsatisfiable.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  call:
    uses: ./.github/workflows/other.yml
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - run: echo build
EOF
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "a reusable-workflow job is exempt"

# 6. Every workflow file is checked, not just the first one.
r="$(new_repo)"
good_workflow "$r" ci
cat > "$r/.github/workflows/deploy.yml" <<'EOF'
name: Deploy
on: [push]
jobs:
  ship:
    runs-on: ubuntu-latest
    steps:
      - run: echo ship
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "a problem in the second file fails"
expect_contains "$r/out" "deploy.yml" "the second file is named"

# 7. actionlint's own findings fail the script.
r="$(new_repo)"
good_workflow "$r" ci
STUB_ACTIONLINT_EXIT=1 run_lint "$r"
expect_not_contains "$r/exit-code" "0" "actionlint failure fails the script"

# 8. The image fallbacks mount the repo. (Which copy of each tool runs, and
#    with which flags, is the tool matrix further down.)
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r"
expect_contains "$r/stub.log" "$r:/repo" "the docker fallback mounts the repo"

# 9. The parse from the yq image still flags jobs.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo build
EOF
STUB_PATH="$NO_YQ_BIN" run_lint "$r"
expect_not_contains "$r/exit-code" "0" "the docker parse still flags a bad job"

# 10. A tree with no workflows is a setup mistake, not a pass.
r="$(new_repo)"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "no workflow files exits non-zero"
expect_contains "$r/out" "no workflow files" "no workflow files says so"

# 11. A workflow file with no jobs at all would make the timeout check
#     vacuous — fail instead of silently reporting success.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs: {}
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "a workflow with no jobs exits non-zero"
expect_contains "$r/out" "no jobs" "a workflow with no jobs says so"

# 12. A timeout check that cannot run fails the lint. Without this the
#     check degrades silently: no output reads exactly like nothing to fix.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$BROKEN_JQ_BIN" run_lint "$r"
expect_not_contains "$r/exit-code" "0" "a broken timeout check exits non-zero"
expect_contains "$r/out" "could not read its jobs" \
  "a broken timeout check says which file it gave up on"

# 13. --help documents usage without running any tool.
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r" --help
expect_eq "$(cat "$r/exit-code")" 0 "--help exits 0"
expect_contains "$r/out" "usage: scripts/lint-workflows.sh" \
  "--help prints usage"
expect_eq "$(wc -c < "$r/stub.log")" 0 "--help runs no tools"

# 14. Unknown options are rejected rather than silently ignored.
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r" --wat
expect_contains "$r/out" "unknown option" "unknown option is reported"
expect_not_contains "$r/exit-code" "0" "unknown option exits non-zero"
expect_eq "$(wc -c < "$r/stub.log")" 0 "unknown option runs no tools"

# --- shellcheck over the repo's shell scripts (#291) -----------------------

# A shell script that is not the linter itself, so discovery has something
# to find beyond scripts/lint-workflows.sh.
extra_script() { # <repo> <relative path> [body]
  mkdir -p "$(dirname "$1/$2")"
  cat > "$1/$2" <<EOF
#!/usr/bin/env bash
${3:-echo hello}
EOF
}

# 15. The clean run announces the shellcheck pass and hands it every shell
#     script in the tree, the linter itself included.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" automation/dispatch.sh
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "a shellcheck-clean tree exits 0"
expect_contains "$r/out" "shellcheck" "the clean run names the shellcheck check"
expect_contains "$r/stub.log" "automation/dispatch.sh" \
  "shellcheck is handed scripts outside scripts/"
expect_contains "$r/stub.log" "scripts/lint-workflows.sh" \
  "shellcheck is handed the linter itself"

# 16. shellcheck's findings fail the script, like actionlint's do.
r="$(new_repo)"
good_workflow "$r" ci
STUB_SHELLCHECK_EXIT=1 run_lint "$r"
expect_not_contains "$r/exit-code" "0" "a shellcheck finding fails the script"

# 17. No severity filter. shellcheck's `info` tier holds SC2086 and friends,
#     so a `--severity` floor would trade real bugs for quiet — including
#     quiet about the version-skew false positives it is tempting to reach
#     for it over (a trap handler is SC2317 to one release and SC2329 to
#     another, #340). Those get a line-level disable naming every code the
#     releases in play emit.
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r"
expect_contains "$r/stub.log" "koalaman/shellcheck" \
  "the severity case really did run shellcheck"
expect_not_contains "$r/stub.log" "--severity" \
  "the shellcheck image runs with no severity filter"
STUB_PATH="$STUB_BIN" run_lint "$r"
expect_not_contains "$r/stub.log" "--severity" \
  "a local shellcheck runs with no severity filter"

# 18. Dependency and build trees are not ours to lint — thousands of vendored
#     scripts would drown the real findings (and slow the check to a crawl).
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" ui/node_modules/some-pkg/install.sh
extra_script "$r" api/target/debug/build/gen.sh
extra_script "$r" .claude/worktrees/other/scripts/dev.sh
run_lint "$r"
expect_not_contains "$r/stub.log" "node_modules" \
  "node_modules is not shellchecked"
expect_not_contains "$r/stub.log" "api/target" \
  "build output is not shellchecked"
expect_not_contains "$r/stub.log" ".claude" \
  "worktrees parked under .claude are not shellchecked"

# --- annotated docker-image pins (#327) ------------------------------------

# Held in a variable rather than written inline: the pin check is line-based
# and would otherwise flag this harness's own fixture text.
pin='PINNED_IMAGE="busybox:1.36"'

# 19. A pinned image with no `# renovate:` annotation above it is invisible
#     to renovate and would rot silently, so the lint rejects it.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/thing.sh "$pin"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "an unannotated image pin exits non-zero"
expect_contains "$r/out" "scripts/thing.sh" \
  "an unannotated image pin names the file"
expect_contains "$r/out" "renovate" \
  "an unannotated image pin says what is missing"

# 20. With the annotation renovate needs, the same pin is fine.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/thing.sh "# renovate: datasource=docker
$pin"
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "an annotated image pin is accepted"

# 21. The annotation has to be the renovate one — an ordinary comment above
#     the pin must not satisfy the check.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/thing.sh "# pinned deliberately
$pin"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" \
  "an ordinary comment does not satisfy the annotation check"

# 22. An assignment with no pinned tag (an image chosen at runtime) has
#     nothing for renovate to track, so it must not be flagged.
r="$(new_repo)"
good_workflow "$r" ci
# The fixture is a literal line of a generated script, not an expansion.
# shellcheck disable=SC2016
extra_script "$r" scripts/thing.sh 'RUNTIME_IMAGE="$1"'
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 \
  "an unpinned image assignment is not flagged"

# --- deterministic mode: --images / KARI_LINT_FORCE_IMAGES (#340) ----------
# Whichever actionlint/shellcheck/yq a machine happens to have installed is
# not the version the pins name, and for shellcheck the difference is not
# only missing findings: 0.9 (what GitHub runners ship) reports a trap
# handler as SC2317 where 0.11 (the pin) reports SC2329, so a tree that is
# clean under one is red under the other. The flag skips every `command -v`
# probe so a run answers with the pins and nothing else — that is what CI
# passes, which makes the pins the single source of truth for "clean".

# 23. The tool matrix: for each combination of installed tools and forcing
#     switch, which copy of every tool ran, and that it ran with its flags
#     (the table is tool_row above). Each tool is probed on its own, so a
#     missing one falls back without dragging the others along; --images and
#     a truthy KARI_LINT_FORCE_IMAGES skip every probe, since one probe left
#     in place is one version the pins do not describe; a falsy value leaves
#     the fast path alone, so an exported 0 does not cost three image pulls.
tool_case() { # <name> <stub dir> <FORCE_IMAGES value> <arg> <want per TOOL>
  local name="$1" stub="$2" force="$3" arg="$4" r tool
  shift 4
  r="$(new_repo)"
  good_workflow "$r" ci
  KARI_LINT_FORCE_IMAGES="$force" STUB_PATH="$stub" \
    run_lint "$r" ${arg:+"$arg"}
  expect_eq "$(cat "$r/exit-code")" 0 "$name: a clean tree exits 0"
  for tool in "${TOOLS[@]}"; do
    expect_tool "$r" "$tool" "$1" "$name"
    shift
  done
}
tool_case "nothing installed" "$DOCKER_ONLY_BIN" "" "" image image image
tool_case "everything installed" "$STUB_BIN" "" "" local local local
tool_case "only yq installed" "$NO_ACTIONLINT_BIN" "" "" image image local
tool_case "only actionlint installed" "$NO_YQ_BIN" "" "" local image image
tool_case "--images" "$STUB_BIN" "" --images image image image
tool_case "KARI_LINT_FORCE_IMAGES=1" "$STUB_BIN" 1 "" image image image
tool_case "KARI_LINT_FORCE_IMAGES=true" "$STUB_BIN" true "" image image image
tool_case "KARI_LINT_FORCE_IMAGES=0" "$STUB_BIN" 0 "" local local local

# 24. Forcing the pins without docker fails, and fails before running
#     anything: silently falling back to the local binaries would hand back
#     exactly the answer the flag was used to avoid.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$NO_DOCKER_BIN" run_lint "$r" --images
expect_not_contains "$r/exit-code" "0" "--images without docker exits non-zero"
expect_contains "$r/out" "docker" "--images without docker names docker"
expect_contains "$r/out" "--images" "--images without docker names the flag"
expect_eq "$(wc -c < "$r/stub.log")" 0 \
  "--images without docker runs no tools"
# The same tree without the flag is clean, so the failure above is the flag
# and not something wrong with the fixture.
STUB_PATH="$NO_DOCKER_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "the same tree without --images is clean"

# 25. --help documents the flag; an undiscoverable switch is one nobody
#     reaches for when a local run disagrees with CI.
r="$(new_repo)"
good_workflow "$r" ci
run_lint "$r" --help
expect_contains "$r/out" "--images" "--help documents --images"
expect_contains "$r/out" "KARI_LINT_FORCE_IMAGES" \
  "--help documents the env var"

# --- local composite actions carry a step-level timeout (#387) -------------
# A composite action's own steps cannot set timeout-minutes (a GitHub
# limitation), so the calling step is the only place its setup can be
# bounded separately from the job.

# 26. A `uses: ./...` step without one is named, with its job; third-party
#     actions and local callers that set one are not flagged.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - name: Bounded stack
        timeout-minutes: 12
        uses: ./.github/actions/bounded
      - name: Unbounded stack
        uses: ./.github/actions/unbounded
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" \
  "a local action step without timeout-minutes exits non-zero"
expect_contains "$r/out" "e2e: step \"Unbounded stack\"" \
  "an unbounded local action step names its job and step"
expect_contains "$r/out" "./.github/actions/unbounded" \
  "an unbounded local action step names the action"
expect_not_contains "$r/out" '"Bounded stack"' \
  "a local action step with a timeout is not flagged"
expect_not_contains "$r/out" "checkout" \
  "a third-party action step needs no timeout"

# 27. An unnamed step is identified by position, and the value has to be a
#     positive integer like the job-level one.
r="$(new_repo)"
cat > "$r/.github/workflows/ci.yml" <<'EOF'
name: CI
on: [push]
jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - run: echo first
      - uses: ./.github/actions/stack
        timeout-minutes: 0
EOF
run_lint "$r"
expect_not_contains "$r/exit-code" "0" \
  "a local action step timeout of 0 exits non-zero"
expect_contains "$r/out" "e2e: step 2" "an unnamed step is named by position"
expect_contains "$r/out" "positive integer" \
  "a bad step timeout explains the requirement"

# --- image pins quoted inside heredocs (#338) -------------------------------

# 28. A pin-shaped line in a heredoc body is text, not an assignment, so it
#     needs no annotation — but the check resumes after the terminator, and
#     a here-string (<<<) opens nothing.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/usage.sh "cat <<'USAGE'
  $pin scripts/usage.sh
USAGE
cat <<-EOF
	$pin
	EOF
grep -q x <<< \"\$1\"
$pin"
run_lint "$r"
expect_not_contains "$r/out" "scripts/usage.sh:3:" \
  "a pin in a quoted heredoc is not flagged"
expect_not_contains "$r/out" "scripts/usage.sh:6:" \
  "a pin in a tab-stripped heredoc is not flagged"
expect_contains "$r/out" "scripts/usage.sh:9:" \
  "a pin after the heredocs and a here-string is still flagged"

# 29. A `<<WORD` in a comment opens nothing, and a heredoc that never closes
#     fails loudly: a line scan that misread an opener must not quietly
#     exempt the rest of the file.
# Built from a variable so this file's own source holds no unclosed opener.
open='cat <''<EOF'
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/open.sh "# write it with $open
$pin"
run_lint "$r"
expect_contains "$r/out" "scripts/open.sh:3:" \
  "a heredoc opener in a comment opens nothing"
extra_script "$r" scripts/open.sh "$open
never closed"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "an unclosed heredoc exits non-zero"
expect_contains "$r/out" "never closed" "an unclosed heredoc says so"

# 30. Every delimiter shell accepts closes its heredoc: a quoted one may
#     hold any character, and `<<\WORD` quotes it with a backslash. A
#     delimiter misread as shorter never closes, which fails the lint on
#     correct shell.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/delims.sh "cat <<\"END-X\"
$pin
END-X
cat <<'a.b'
$pin
a.b
$pin"
extra_script "$r" scripts/backslash.sh "cat <<\\EOF
$pin
EOF
$pin"
run_lint "$r"
expect_not_contains "$r/out" "never closed" \
  "a quoted delimiter with a non-word character closes its heredoc"
expect_not_contains "$r/out" "scripts/delims.sh:3:" \
  "a pin in a heredoc with a double-quoted delimiter is not flagged"
expect_not_contains "$r/out" "scripts/delims.sh:6:" \
  "a pin in a heredoc with a single-quoted dotted delimiter is not flagged"
expect_contains "$r/out" "scripts/delims.sh:8:" \
  "a pin after the quoted-delimiter heredocs is still flagged"
expect_not_contains "$r/out" "scripts/backslash.sh:3:" \
  "a pin in a backslash-quoted heredoc is not flagged"
expect_contains "$r/out" "scripts/backslash.sh:5:" \
  "a pin after the backslash-quoted heredoc is still flagged"

# 31. `<<` inside arithmetic is a left shift, not a heredoc opener.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/shift.sh "echo \"\$((1 << bits))\"
(( mask = 1<<width ))
echo \$(( (1 << n) - 1 ))
$pin"
run_lint "$r"
expect_not_contains "$r/out" "never closed" \
  "an arithmetic left shift opens no heredoc"
expect_contains "$r/out" "scripts/shift.sh:5:" \
  "a pin after an arithmetic shift is still flagged"

# --- 80-column lines (#338) -------------------------------------------------

printf -v cols80 '%80s' ''
cols80="${cols80// /x}"

# 32. A shell script line of 81 characters fails, naming file and line; one
#     of exactly 80 is fine.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/fits.sh "#${cols80:1}"
extra_script "$r" scripts/wide.sh "#$cols80"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "an 81-character line exits non-zero"
expect_contains "$r/out" "scripts/wide.sh:2:" \
  "an 81-character line names its file and line"
expect_contains "$r/out" "80 characters" \
  "an 81-character line names the limit"
expect_not_contains "$r/out" "fits.sh" "an 80-character line is fine"

# 33. Width is counted in characters, not bytes: an em dash is three bytes
#     of UTF-8 and one column.
r="$(new_repo)"
good_workflow "$r" ci
extra_script "$r" scripts/fits.sh "#—${cols80:2}"
run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 \
  "an 80-character line holding multibyte characters is fine"
extra_script "$r" scripts/wide.sh "#—${cols80:1}"
run_lint "$r"
expect_contains "$r/out" "scripts/wide.sh:2:" \
  "an 81-character line holding multibyte characters fails"

# 34. Workflow and composite-action YAML is held to the same width.
r="$(new_repo)"
good_workflow "$r" ci
printf '# %s\n' "$cols80" >> "$r/.github/workflows/ci.yml"
mkdir -p "$r/.github/actions/stack"
printf 'name: stack\n# %s\n' "$cols80" > "$r/.github/actions/stack/action.yml"
run_lint "$r"
expect_not_contains "$r/exit-code" "0" "a wide workflow line exits non-zero"
expect_contains "$r/out" ".github/workflows/ci.yml:14:" \
  "a wide workflow line names its file and line"
expect_contains "$r/out" ".github/actions/stack/action.yml:2:" \
  "a wide composite-action line names its file and line"

# --- a tool that cannot run is not a finding (#486) ------------------------
# The lint still exits non-zero when a check cannot run — a check that
# examines nothing must never read like a pass — but with its own status
# (2) and its own closing line, naming the tool and why, so a missing
# daemon cannot be mistaken for a finding, or a finding for a missing
# daemon.

# 35. Docker installed without a daemon, no tool installed: every check
#     that needs one says it cannot run, none is reported as failing, and
#     the checks needing no tool still run.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$NO_DAEMON_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "no daemon: exits 2, not 0 or 1"
expect_contains "$r/out" "Is the docker daemon running?" \
  "no daemon: shows docker's own error"
expect_contains "$r/out" "daemon" "no daemon: names the daemon as the cause"
for tool in actionlint shellcheck yq; do
  expect_contains "$r/out" "$tool: cannot run" "no daemon: names $tool"
done
expect_not_contains "$r/out" "Lint failed" \
  "no daemon: the closing line is not the findings one"
expect_not_contains "$r/out" "parsed as YAML" \
  "no daemon: no workflow is reported as unparseable"
expect_contains "$r/out" "not a lint finding" \
  "no daemon: the closing line says this is not a finding"
expect_eq "$(grep -c '^docker run' "$r/stub.log")" 0 \
  "no daemon: no image is run once the daemon is known unreachable"
expect_contains "$r/out" "annotated docker-image pins" \
  "no daemon: the pin check still runs"
expect_contains "$r/out" "line width" "no daemon: the width check still runs"

# 36. ...and a real finding from a check that did run still reads as one:
#     exit 1, the findings line, and the could-not-run report as well.
extra_script "$r" scripts/wide.sh "#$cols80"
STUB_PATH="$NO_DAEMON_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 1 "no daemon + a finding: exits 1"
expect_contains "$r/out" "scripts/wide.sh:2:" \
  "no daemon + a finding: the finding is reported"
expect_contains "$r/out" "Lint failed" \
  "no daemon + a finding: the findings line is printed"
expect_contains "$r/out" "not a lint finding" \
  "no daemon + a finding: the missing tools are still reported"

# 37. --images on a machine whose docker has no daemon: the same report,
#     naming the flag, since the local binaries are deliberately not used.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$NO_DAEMON_BIN" run_lint "$r" --images
expect_eq "$(cat "$r/exit-code")" 2 "--images, no daemon: exits 2"
expect_contains "$r/out" "--images" "--images, no daemon: names the flag"
expect_contains "$r/out" "actionlint: cannot run" \
  "--images, no daemon: names the tools"
expect_not_contains "$r/out" "Lint failed" \
  "--images, no daemon: the closing line is not the findings one"

# 38. Every tool installed: a dead daemon does not matter, and is not even
#     asked about — the probe runs only when an image would be used.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$ALL_LOCAL_NO_DAEMON_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "all local, no daemon: clean exits 0"
expect_not_contains "$r/stub.log" "docker" \
  "all local, no daemon: docker is never called"

# 39. No docker at all, and nothing installed: the same report, not the old
#     bare "docker is required" exit that skipped the tool-free checks.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$EMPTY_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "no docker, no tools: exits 2"
expect_contains "$r/out" "docker is not installed" \
  "no docker, no tools: says docker is not installed"
expect_contains "$r/out" "shellcheck: cannot run" \
  "no docker, no tools: names shellcheck"
expect_contains "$r/out" "line width" \
  "no docker, no tools: the width check still runs"

# 40. A yq on PATH that is not mikefarah v4 is named as the wrong tool, not
#     reported as a workflow that fails to parse; the other checks run.
r="$(new_repo)"
good_workflow "$r" ci
STUB_PATH="$WRONG_YQ_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "wrong yq: exits 2"
expect_contains "$r/out" "yq: cannot run" "wrong yq: names yq"
expect_contains "$r/out" "mikefarah" "wrong yq: names the yq it needs"
expect_contains "$r/out" "yq 3.4.3" "wrong yq: shows what the yq reported"
expect_not_contains "$r/out" "parsed as YAML" \
  "wrong yq: no workflow is reported as unparseable"
expect_not_contains "$r/stub.log" "-o=json" \
  "wrong yq: no conversion is attempted with it"
expect_tool "$r" actionlint local "wrong yq"
expect_tool "$r" shellcheck local "wrong yq"

# 41. An image that docker cannot start (exit 125: a failed pull, say) is a
#     tool that could not run, not a finding from it.
r="$(new_repo)"
good_workflow "$r" ci
STUB_ACTIONLINT_EXIT=125 STUB_PATH="$DOCKER_ONLY_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "image start failure: exits 2"
expect_contains "$r/out" "actionlint: cannot run" \
  "image start failure: names the tool"
expect_not_contains "$r/out" "Lint failed" \
  "image start failure: the closing line is not the findings one"

# 42. ...and the same for the yq image, which the timeout check runs once per
#     workflow: the first failure stops the loop, and no workflow is reported
#     as unparseable — the symptom #486 was filed for.
r="$(new_repo)"
good_workflow "$r" ci
good_workflow "$r" deploy
STUB_YQ_IMAGE_EXIT=125 STUB_PATH="$DOCKER_ONLY_BIN" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "yq image start failure: exits 2"
expect_contains "$r/out" "yq: cannot run" \
  "yq image start failure: names yq"
expect_not_contains "$r/out" "parsed as YAML" \
  "yq image start failure: no workflow is reported as unparseable"
expect_not_contains "$r/out" "Lint failed" \
  "yq image start failure: the closing line is not the findings one"
expect_eq "$(grep -c "mikefarah/yq" "$r/stub.log")" 1 \
  "yq image start failure: the image is not retried for every workflow"

# 43. mikefarah releases before about v4.13 print `yq version 4.9.6`, with no
#     project URL: still the right yq, so it is used, not refused.
r="$(new_repo)"
good_workflow "$r" ci
STUB_YQ_VERSION="yq version 4.9.6" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 "old mikefarah yq: the lint passes"
expect_not_contains "$r/out" "cannot run" "old mikefarah yq: is not refused"
expect_tool "$r" yq local "old mikefarah yq"

# 44. ...but mikefarah's v3, which takes different flags, still is.
r="$(new_repo)"
good_workflow "$r" ci
STUB_YQ_VERSION="yq version 3.4.1" run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 2 "mikefarah yq v3: exits 2"
expect_contains "$r/out" "yq: cannot run" "mikefarah yq v3: names yq"

# --- the harness's own PATH guard (#357, #385) ------------------------------

# 45. A lint that calls something off CORE_BIN_CMDS is caught even when, as
#     here, it discards the result and the lint itself still passes — which
#     is exactly why the guard cannot rely on the lint failing.
r="$(new_repo)"
good_workflow "$r" ci
{
  echo '#!/usr/bin/env bash'
  echo 'not-a-core-command > /dev/null 2>&1'
  tail -n +2 "$LINT"
} > "$r/scripts/lint-workflows.sh"
EXPECT_MISSING=1 run_lint "$r"
expect_eq "$(cat "$r/exit-code")" 0 \
  "the guard case's lint passes on its own"
expect_contains "$r/missing.log" "not-a-core-command" \
  "the PATH guard records a command missing from CORE_BIN_CMDS"

finish_tests
