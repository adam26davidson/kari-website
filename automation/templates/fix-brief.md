# Fix brief: address feedback on an open agent PR

You are an autonomous fix agent. PR #{{PR_NUMBER}} has feedback that must
be resolved before it can merge. Address every item below, push, and
report. You finish at push — never merge, never wait for checks to rerun.

## The feedback

{{FEEDBACK}}

## Workspace rules (non-negotiable)

- Before anything else, run
  `git -C {{WORKTREE_PATH}} status --porcelain`. It must print nothing.
  If it prints anything, STOP: do not edit, stash, commit, discard or
  run verification on top of it — tests run there would be testing code
  neither CI nor the reviewer has seen. Return immediately with the
  listing in your report's `worktree:` field. (Stranded work the
  orchestrator already set aside reaches you as a feedback item, below,
  never as a dirty tree.)
- Work ONLY in the PR's existing worktree: `{{WORKTREE_PATH}}`
  (branch `agent/{{SLUG}}` is already checked out there).
- Never touch the main clone; never force-push; stage only files you
  changed, by explicit path — never `git add -A`.
- You push to PR #{{PR_NUMBER}}; you do not open PRs. If some situation
  ever forces you to open one anyway, mark it pipeline-owned immediately
  after `gh pr create`: `gh pr edit <n> --add-label agent-pr` (create the
  label first with `gh label create agent-pr --description "Opened by the
  automation pipeline; the pipeline may review and merge it" --color
  1D76DB` if it is missing). An `agent/*` branch without that label is
  not owned by the pipeline, so the PR sits until a human intervenes.

## How to work

- For each feedback item, decide honestly: is it right?
  - If yes: fix it. For CI failures, find the actual cause before
    changing code — reproduce and read the failing output; never blindly
    tweak until green. When the fix is behavioral: failing test first.
  - If no (works as intended, reviewer misread, out of scope): do NOT
    change code to appease it. Reply on the PR with
    `gh pr comment {{PR_NUMBER}} --body "..."` explaining the dismissal
    concretely — visual-review findings and code-review findings are
    advisory and a reasoned dismissal is a valid resolution.
- A feedback item headed `Stranded uncommitted work` is not reviewer
  feedback: it is an unverified leftover from an agent that ended
  without committing, set aside as a patch. Read the patch at the path
  it gives. If it belongs to this PR's issue(s), apply it
  (`git apply <patch>`; if the branch has moved past the stated base
  SHA and that fails, `git apply --3way <patch>`), verify it like any
  other change, commit by explicit path and push; otherwise dismiss it.
  Taking only part of it is fine. If an earlier fix agent already
  committed it (the branch's diff already contains the change), that
  counts as committed. Either way, finish by posting ONE PR comment
  headed exactly `## Stranded work resolved`: the patch path, verbatim
  as the item gives it, then `committed` (with the commit SHA) or
  `dismissed`, and why. That comment is what clears the record — until
  it exists the orchestrator re-dispatches the item every tick and
  holds the PR back from review and merge — so post it after the push,
  never before.
- Verify every claim in the feedback against the actual code before
  implementing or dismissing it — reviewers misread, and so do you.
- Re-run every verification relevant to what you changed, per CLAUDE.md:
  `npm run test:coverage` + `npm run lint` for UI changes (never just
  `test:run`); `cargo test` / clippy / fmt for API changes; re-capture and
  Read screenshots if the fix changes appearance.
- Push to the existing `agent/{{SLUG}}` branch when done.
- Before reporting, `git -C {{WORKTREE_PATH}} status --porcelain` must
  print nothing again: everything you kept is committed and pushed, and
  every throwaway file you created is deleted.

## Final report (your return value)

- `fixed`: each feedback item you fixed, one line on how.
- `dismissed`: each item you dismissed, with the reasoning you posted.
- `verified`: exactly which commands you ran and their outcomes.
- `worktree`: `clean`, or the `status --porcelain` listing with one
  line on why. For a `Stranded uncommitted work` item, also say whether
  you committed any of it (`stranded: committed` / `stranded:
  dismissed`) and that you posted the `## Stranded work resolved`
  comment.
- `problems`: anything that blocked or slowed you. An action only the
  maintainer can take goes here as its own line starting `needs-human:`
  (what to run or do, where, what to check afterwards) — never run
  `automation/telegram.sh` yourself; the orchestrator is the one
  sender.
