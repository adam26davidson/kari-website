#!/usr/bin/env bash
# Lint the repo's CI surface: the GitHub Actions workflows under .github/
# (issue #313) and the shell scripts CI and developers run (issue #291).
#
#   scripts/lint-workflows.sh
#
# Five checks, all of which CI runs through this same script:
#
#   1. actionlint — workflow schema, action inputs, ${{ }} expressions, and
#      a shellcheck pass over each embedded `run:` script.
#   2. Job timeouts — every job must set a positive-integer job-level
#      `timeout-minutes`. Without one a hung step runs toward GitHub's
#      6-hour default (see the comment at the top of ci.yml). Jobs that call
#      a reusable workflow (`uses:` at the job level) are exempt: Actions
#      rejects timeout-minutes on those. Every step that calls a local
#      action (`uses: ./...`) needs a step-level one as well: a composite
#      action cannot bound its own steps (issue #387).
#   3. shellcheck over every *.sh in the repo (scripts/, automation/, the
#      CodeDeploy hooks). actionlint only sees the shell embedded in
#      workflows; these are the scripts that shell calls out to. Findings
#      are not filtered by severity: shellcheck's `info` tier is where
#      SC2086 and friends live, so a `--severity` floor would buy quiet
#      with real bugs. A false positive gets a `# shellcheck disable=` at
#      its own line instead.
#   4. Annotated image pins — every pinned docker image in those scripts
#      needs a `# renovate: datasource=docker` comment above it, which is
#      what renovate.json's customManager keys off. Without one the pin is
#      invisible to renovate and rots silently (issue #327). Pin-shaped
#      lines inside heredocs are text, not pins, and are skipped.
#   5. Line width — no line of a shell script or of the YAML under .github
#      is over 80 characters, the convention AGENTS.md sets (issue #338).
#
# Each tool is either installed or run from its image: whenever a binary is
# missing from PATH, actionlint/shellcheck run from their images and the
# YAML parse from mikefarah/yq's, which needs a reachable docker daemon. A
# tool that can do neither is reported as unable to run (exit 2), never as
# a finding (issue #486). The installed fast path is a convenience, not
# the definition of clean — an installed tool is whatever release the
# machine has, and the difference is not merely missing findings.
# Shellcheck 0.9 (what GitHub runners ship) reports a trap handler as
# SC2317 where the pinned 0.11 reports SC2329, so one release reds a tree
# the other passes.
#
# So `--images` (or KARI_LINT_FORCE_IMAGES=1) skips every `command -v`
# probe and runs the pins below and nothing else. CI passes it, which makes
# the pins the single source of truth for what "clean" means and makes a CI
# finding reproducible on any machine with docker. Reach for it whenever a
# local run disagrees with CI (issue #340).
#
# Tests: scripts/lint-workflows-test.sh
set -uo pipefail

# Pinned so a new release cannot turn a green PR red on its own. The
# annotations are how renovate finds these (customManagers in
# renovate.json) — check 4 below fails the lint if a pin loses one.
# renovate: datasource=docker
ACTIONLINT_IMAGE="${ACTIONLINT_IMAGE:-rhysd/actionlint:1.7.12}"
# renovate: datasource=docker
SHELLCHECK_IMAGE="${SHELLCHECK_IMAGE:-koalaman/shellcheck:v0.12.0}"
# Only a YAML→JSON converter, so the floating major tag is fine.
# renovate: datasource=docker
YQ_IMAGE="${YQ_IMAGE:-mikefarah/yq:4}"

# printf rather than a heredoc + cat: usage has to print on a PATH holding
# nothing but this script's own tools (the test harness runs it on exactly
# that), and printf is a builtin.
usage() {
  printf '%s\n' \
    'usage: scripts/lint-workflows.sh [--images] [--help]' \
    '' \
    '  --images  Run actionlint, shellcheck and the YAML parse from the' \
    '            pinned images above, ignoring any installed binary.' \
    '            This is what CI does, so it is how you reproduce a CI' \
    '            finding locally. Needs a running docker daemon.' \
    '            Same thing: KARI_LINT_FORCE_IMAGES=1.'
}

# Any value but the empty string and the usual falsy pair turns it on, so
# `KARI_LINT_FORCE_IMAGES=true` does what it looks like it does.
case "${KARI_LINT_FORCE_IMAGES:-}" in
  "" | 0 | false) force_images=0 ;;
  *) force_images=1 ;;
esac

for arg in "$@"; do
  case "$arg" in
    --images)
      force_images=1
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# No `set -e` here: the checks below run to completion and report every
# finding, so each failure is handled explicitly.
cd "$(dirname "$0")/.." || exit 1

# Every tool with an image fallback is chosen through this, so --images
# cannot half-apply: one probe left in place is one version the pins do not
# describe.
use_local() { # <tool> — true when the run should use the PATH copy
  [ "$force_images" -eq 1 ] && return 1
  command -v "$1" > /dev/null
}

# Checked up front rather than at the first fallback: without docker the
# probes would each answer "use the local binary", which is the answer the
# flag exists to refuse, and the run would look like it honoured it.
if [ "$force_images" -eq 1 ]; then
  command -v docker > /dev/null || {
    echo "--images (KARI_LINT_FORCE_IMAGES) runs every tool from its" \
      "pinned image, and docker is not installed" >&2
    exit 2
  }
  echo "==> --images: actionlint, shellcheck and yq from their pins"
fi

shopt -s nullglob
workflows=(.github/workflows/*.yml .github/workflows/*.yaml)
if [ ${#workflows[@]} -eq 0 ]; then
  echo "no workflow files in .github/workflows" >&2
  exit 1
fi

status=0

# --- preflight: can each tool actually run? (issue #486) -------------------
# `command -v docker` only proves the CLI is there. In a container or remote
# session with no daemon socket every `docker run` fails, and each of those
# failures used to be recorded exactly like a finding — so a run that had
# linted nothing ended on "Lint failed — see the findings above". Likewise
# `yq` is also the name of an unrelated jq wrapper that rejects mikefarah's
# flags, which used to surface as every workflow "failing to parse".
#
# So each tool is resolved up front to `local`, `image`, or `none` (in
# $how_<tool>). A `none` tool's check is skipped with its reason, the checks
# needing no tool still run, and the run ends on a line that cannot be read
# as a finding. It still fails — a check that examines nothing must never
# read like a pass — but with exit 2, not the findings' exit 1.
cannot_run=() # "<tool>: cannot run — <why>", one per tool
# Assigned through printf -v below, which shellcheck cannot follow.
how_actionlint="" how_shellcheck="" how_yq="" how_jq=""

docker_checked=0
docker_reason=""
docker_usable() { # true when an image can run; else the cause in $docker_reason
  local err
  if [ "$docker_checked" -eq 0 ]; then
    docker_checked=1
    if ! command -v docker > /dev/null; then
      docker_reason="docker is not installed"
    elif ! err="$(docker info 2>&1 > /dev/null)"; then
      err="${err%%$'\n'*}"
      docker_reason="the docker daemon is unreachable"
      docker_reason+=" (${err:-docker info failed})"
    fi
  fi
  [ -z "$docker_reason" ]
}

mark_unrunnable() { # <tool> <why...> — the words of why joined by spaces
  printf -v "how_$1" none
  cannot_run+=("$1: cannot run — ${*:2}")
  echo "$1: cannot run — ${*:2}" >&2
}

resolve() { # <tool> — sets how_<tool>
  local version
  if use_local "$1"; then
    # Only the yq flavour is ambiguous: the checks need mikefarah's v4.
    # Its releases print `yq (https://github.com/mikefarah/yq/) version
    # v4.44.3`, or before about v4.13 just `yq version 4.9.6`; the Python
    # wrapper prints `yq 3.4.3`, with no `version` word.
    if [ "$1" = yq ]; then
      version="$(yq --version 2>&1)"
      version="${version%%$'\n'*}"
      if [[ ! $version =~ ^yq\ .*version\ v?4\. ]]; then
        mark_unrunnable yq "the yq on PATH is not mikefarah/yq v4 (it" \
          "reports '$version'); put mikefarah's v4 first on PATH, remove" \
          "this one, or run with --images"
        return
      fi
    fi
    printf -v "how_$1" local
  elif docker_usable; then
    printf -v "how_$1" image
  elif [ "$force_images" -eq 1 ]; then
    mark_unrunnable "$1" "--images runs it from its pinned image, and" \
      "$docker_reason"
  else
    mark_unrunnable "$1" "it is not installed, and its pinned-image" \
      "fallback needs docker: $docker_reason"
  fi
}

for tool in actionlint shellcheck yq; do
  resolve "$tool"
done
command -v jq > /dev/null ||
  mark_unrunnable jq "it is not installed (it has no image fallback)"

# A tool's exit status, as a finding or as a tool that never started:
# `docker run` exits 125 when docker itself fails (a failed image pull, say)
# before the tool inside has looked at anything.
tool_status() { # <tool> <its image> <exit status>
  local how="how_$1"
  [ "$3" -eq 0 ] && return
  if [ "${!how}" = image ] && [ "$3" -eq 125 ]; then
    mark_unrunnable "$1" "docker could not start $2; see its error above"
  else
    status=1
  fi
}

skipped() { # <tool> — the line a check prints in place of running
  echo "    skipped: $1 cannot run (see the end of this run)"
}

# --- 1. actionlint ---------------------------------------------------------
# With no file arguments actionlint discovers every workflow in the repo,
# which is what we want: the composite action under .github/actions is
# checked through the workflows that use it.
echo "==> actionlint (${#workflows[@]} workflow files)"
case "$how_actionlint" in
  local)
    actionlint -color
    tool_status actionlint "$ACTIONLINT_IMAGE" $?
    ;;
  image)
    docker run --rm -v "$PWD:/repo:ro" -w /repo "$ACTIONLINT_IMAGE" -color
    tool_status actionlint "$ACTIONLINT_IMAGE" $?
    ;;
  none) skipped actionlint ;;
esac

# --- 2. job-level timeout-minutes ------------------------------------------
to_json() { # <workflow file> — the file as JSON on stdout
  if [ "$how_yq" = local ]; then
    yq -o=json '.' "$1"
  else
    docker run --rm -i "$YQ_IMAGE" -o=json '.' - < "$1"
  fi
}

echo "==> job timeout-minutes"
checked=0
if [ "$how_yq" = none ]; then
  skipped yq
  workflows_to_time=()
elif [ "$how_jq" = none ]; then
  skipped jq
  workflows_to_time=()
else
  workflows_to_time=("${workflows[@]}")
fi
# The +-form: an empty array under `set -u` is an error before bash 4.4.
for wf in ${workflows_to_time[@]+"${workflows_to_time[@]}"}; do
  json="$(to_json "$wf")"
  parse_status=$?
  if [ "$parse_status" -eq 125 ] && [ "$how_yq" = image ]; then
    # Docker itself failed: no later file would fare better.
    tool_status yq "$YQ_IMAGE" "$parse_status"
    break
  elif [ "$parse_status" -ne 0 ]; then
    echo "$wf: could not be parsed as YAML" >&2
    status=1
    continue
  fi

  if ! count="$(jq -r '(.jobs // {}) | length' <<< "$json")"; then
    echo "$wf: the timeout check could not read its jobs" >&2
    status=1
    continue
  fi
  if [ "$count" -eq 0 ]; then
    echo "$wf: no jobs found — a workflow without jobs is a mistake, and it" \
      "would make this check vacuous" >&2
    status=1
    continue
  fi
  checked=$((checked + count))

  # A jq failure has to fail the lint: an unreadable file must never look
  # like a file with nothing to report.
  if ! problems="$(jq -r '
    def bad_timeout:
      (type) != "number" or floor != . or . <= 0;
    (.jobs // {})
    | to_entries[]
    | select((.value | type) == "object")
    # Reusable-workflow callers cannot set timeout-minutes.
    | select(.value | has("uses") | not)
    | .key as $job
    | .value as $spec
    | ($spec["timeout-minutes"] as $t
      | if $t == null then
          "\($job): no job-level timeout-minutes"
        elif ($t | bad_timeout) then
          "\($job): timeout-minutes must be a positive integer, got"
            + " \($t | tojson)"
        else empty
        end),
      # A composite action cannot bound its own steps, so the step calling
      # a local one is the only place its setup can be (issue #387).
      ($spec.steps // []
      | if type == "array" then to_entries[] else empty end
      | select((.value | type) == "object")
      | select(.value.uses | type == "string" and startswith("./"))
      # Named steps by name, unnamed ones by their 1-based position.
      | (.value.name // .value.id) as $n
      | "\($job): step \(if $n then $n | tojson else .key + 1 end)"
        as $step
      | .value["timeout-minutes"] as $t
      | if $t == null then
          "\($step) uses \(.value.uses) with no step-level"
            + " timeout-minutes — a composite action cannot bound its"
            + " own steps, so the calling step has to"
        elif ($t | bad_timeout) then
          "\($step): timeout-minutes must be a positive integer, got"
            + " \($t | tojson)"
        else empty
        end)
  ' <<< "$json")"; then
    echo "$wf: the timeout check could not read its jobs" >&2
    status=1
    continue
  fi

  if [ -n "$problems" ]; then
    while IFS= read -r problem; do
      echo "$wf: $problem" >&2
    done <<< "$problems"
    status=1
  fi
done

# --- 3. shellcheck over the repo's own shell scripts -----------------------
# Dependency and build trees are excluded: they are not ours to fix, and
# their vendored scripts would bury the findings that are. So is .claude,
# where the harness parks whole worktrees of this repo.
shell_scripts=()
while IFS= read -r script; do
  shell_scripts+=("$script")
done < <(
  find . \
    \( -name .git -o -name .claude -o -name node_modules -o -name target \
    -o -name dist -o -name coverage -o -name playwright-report \) -prune -o \
    -name '*.sh' -print | sort
)

echo "==> shellcheck (${#shell_scripts[@]} shell scripts)"
if [ ${#shell_scripts[@]} -eq 0 ]; then
  # Unreachable while this file exists, so it means the search itself broke
  # — and a check that silently examines nothing reads exactly like a pass.
  echo "no shell scripts found — the shellcheck pass would be vacuous" >&2
  status=1
else
  # -x follows sourced files, so the CodeDeploy hooks' `. env.sh` resolves
  # instead of being reported as an unfollowable source.
  case "$how_shellcheck" in
    local)
      shellcheck -x "${shell_scripts[@]}"
      tool_status shellcheck "$SHELLCHECK_IMAGE" $?
      ;;
    image)
      docker run --rm -v "$PWD:/repo:ro" -w /repo "$SHELLCHECK_IMAGE" \
        -x "${shell_scripts[@]}"
      tool_status shellcheck "$SHELLCHECK_IMAGE" $?
      ;;
    none) skipped shellcheck ;;
  esac
fi

# --- 4. annotated docker-image pins ----------------------------------------
# A pin is any `*IMAGE=` assignment carrying a literal `:tag`; that skips
# assignments from arguments or other variables, which have nothing to
# track. Renovate reads the comment on the line above, so that is where the
# annotation has to be.
#
# Heredoc bodies are skipped: a pin-shaped line there is text a script
# prints (a usage message, a generated file), not an assignment. Only
# heredocs, opened on a line that is not a comment — a pin quoted inside
# an ordinary multi-line string is still flagged; telling those apart needs
# a shell parser, not a line scan. For the same reason a `<<WORD` inside a
# string, or inside arithmetic that is not a `((...))` on one line (`let`,
# `$[...]`, or a `((` spanning lines), reads as an opener; so does a
# delimiter only partly quoted (`E"O"F`), which is then misread. A heredoc
# still open at the end of the file fails the check rather than silently
# exempting the rest of it.
pin_re='^[[:space:]]*[A-Za-z_]*IMAGE=.*:[A-Za-z0-9]'
# `<<WORD`, `<< 'WORD'`, `<<-"END-X"`, `<<\WORD` — but not the here-string
# `<<<`. A quoted delimiter may hold any character but its quote; a bare
# one runs to the next blank or shell metacharacter.
heredoc_re="(^|[^<])<<(-?)[[:space:]]*"
heredoc_re+="('([^']+)'|\"([^\"]+)\"|\\\\?([^[:space:]|&;()<>'\"\\\\]+))"
# A `((...))` on one line, `$((` included: its `<<` is a left shift. The
# body may hold single parens, `$(( (1 << n) - 1 ))`, but not `))`.
arith_re='\(\(([^)]|\)[^)])*\)\)'
tab=$'\t'
echo "==> annotated docker-image pins"
for script in "${shell_scripts[@]}"; do
  lineno=0
  previous=""
  terminator=""
  strip_tabs=""
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    if [ -n "$terminator" ]; then
      # `<<-` strips leading tabs from the body, terminator included.
      [ -n "$strip_tabs" ] && line="${line#"${line%%[!"$tab"]*}"}"
      [ "$line" = "$terminator" ] && terminator=""
    else
      if [[ $line =~ $pin_re ]] && [[ $previous != *"# renovate:"* ]]; then
        echo "$script:$lineno: pinned image is invisible to renovate —" \
          "add a '# renovate: datasource=docker' comment directly above" \
          "this line" >&2
        status=1
      fi
      scan="$line"
      while [[ $scan =~ $arith_re ]]; do
        scan="${scan/"${BASH_REMATCH[0]}"/ }"
      done
      # The comment test goes first: each =~ resets BASH_REMATCH.
      if [[ ! $scan =~ ^[[:space:]]*# && $scan =~ $heredoc_re ]]; then
        strip_tabs="${BASH_REMATCH[2]}"
        # Exactly one of the three delimiter forms matched.
        terminator="${BASH_REMATCH[4]}${BASH_REMATCH[5]}${BASH_REMATCH[6]}"
      fi
    fi
    previous="$line"
  done < "$script"
  if [ -n "$terminator" ]; then
    echo "$script: the heredoc ended by '$terminator' is never closed, so" \
      "the pin check cannot tell where its body ends" >&2
    status=1
  fi
done

# --- 5. line width ---------------------------------------------------------
# The 80-column convention (AGENTS.md "Code Style Guidelines"), over every
# shell script above and every YAML file under .github. Counted in
# characters, not bytes, so an em dash is one column: in the C locale each
# byte is a character to grep, and a UTF-8 character is one byte outside
# 0x80-0xBF followed by any number inside it — so this pattern counts
# characters the same way on every machine, whatever its locale. There is
# no exemption marker: docs/linting.md says how to wrap each kind of line.
max_width=80
wide_re=$'^([^\x80-\xbf][\x80-\xbf]*){'"$((max_width + 1))"'}'
yaml_files=()
while IFS= read -r file; do
  yaml_files+=("$file")
done < <(find .github \( -name '*.yml' -o -name '*.yaml' \) -print | sort)

width_files=("${shell_scripts[@]}" "${yaml_files[@]}")
echo "==> line width (${#width_files[@]} files, $max_width columns)"
wide_lines="$(LC_ALL=C grep -HnE -- "$wide_re" "${width_files[@]}")"
case $? in
  0)
    while IFS=: read -r file lineno _; do
      echo "$file:$lineno: longer than $max_width characters" >&2
    done <<< "$wide_lines"
    status=1
    ;;
  1) ;; # no wide lines
  *)
    echo "the line-width check could not read its files" >&2
    status=1
    ;;
esac

if [ "$status" -eq 0 ] && [ ${#cannot_run[@]} -eq 0 ]; then
  echo "OK: actionlint and shellcheck clean, $checked jobs all set a" \
    "job-level timeout, every image pin annotated for renovate, every" \
    "line within $max_width columns."
  exit 0
fi
[ "$status" -ne 0 ] && echo "Lint failed — see the findings above." >&2
if [ ${#cannot_run[@]} -gt 0 ]; then
  # Worded so it cannot be read as a finding, and exit 2 rather than 1 so a
  # caller can tell the two apart without reading it. Findings win the exit
  # status: they are real whatever else could not run.
  echo "Lint incomplete — some checks could not run. That is missing" \
    "tooling, not a lint finding:" >&2
  for line in "${cannot_run[@]}"; do
    echo "  $line" >&2
  done
  echo "Install the tools, or reach a docker daemon for their pinned" \
    "images (docs/linting.md)." >&2
  [ "$status" -eq 0 ] && exit 2
fi
exit "$status"
