# Testing and Coverage

Reference detail for this repo's test suites and the coverage ratchet.
CLAUDE.md carries the commands and the never-lower-a-floor rule; this file
is what you read before adding tests or when a coverage floor fails.

For the e2e stack's prerequisites, see `docs/local-development.md`.

## Two feature configurations, one credential-gated spec

The dev auth bypass (#266) is behind the `dev-auth` cargo feature, so the
API suite runs in BOTH configurations in CI: `cargo test` (the feature set
`cross build --release` deploys, where `dev_auth_tests.rs` proves the
static dev token is rejected) and `cargo test --features dev-auth` (where
it proves the bypass works and that real Auth0 JWTs still do). Clippy runs
twice for the same reason — feature-gated code is invisible to the default
run. Run both before pushing an API change.

On the UI side the same change made every e2e admin journey
credential-free: the test bundle signs itself in. Exactly one spec is still
gated on `E2E_AUTH0_USERNAME` / `E2E_AUTH0_PASSWORD` —
`e2e/admin-auth0-login.spec.ts`, the real Universal Login smoke — and its
Playwright project simply is not built without them. If you are adding an
admin journey, it belongs in the credential-free projects; add to the smoke
only if you are testing Auth0 itself.

## Vitest project layout

`npm run test:coverage` runs `npm run typecheck:all` first (`typecheck`,
then `typecheck:e2e`). That is deliberate: `test:coverage` is the
documented pre-push command for UI changes, so both type checks are
mechanical rather than remembered (#361, #369). `npm run test` /
`test:run` stay typecheck-free to keep the inner loop fast.

The vitest suite is split into two projects (the `projects` block in
`ui/vitest.config.ts`; it lived in a separate `vitest.workspace.ts` until
vitest 4 removed workspace files, #529):

- `unit` (jsdom) — app code. Everything defaults here. Its setup file is
  `ui/test/setup.ts`; tests of that setup itself sit directly in `ui/test/`
  (`ui/test/*.test.ts`) and run here too, under the setup they test.
- `config` (node) — tests that assert on this package's own tooling. These
  go in `ui/test/config/`, with the CSS design invariants in
  `ui/test/design/` (any `ui/test/<dir>/` is `config`).

Coverage stays configured once in `ui/vitest.config.ts` and is measured
across both projects, over every workspace.

## No real network in unit tests

A `unit` test must never really fetch from the configured API or S3 host
(`VITE_API_URL` / `VITE_S3_URL` in `ui/vitest.config.ts`, the
`*.test.local` hosts). `ui/test/setup.ts` installs a guard,
`ui/test/fetch-guard.ts`, that blocks such a fetch and then FAILS the test
that made it — even when the code under test caught the rejection, which
page components do (#360). The failure lists each blocked URL and the test
it came from. Other URLs pass through untouched, so the `config` project's
servers on `localhost` / `127.0.0.1` are unaffected.

So when a component or hook you test calls a service, stub it, either:

- the service module: `vi.mock("@kari/shared/services/site-settings")` (or
  a factory), the usual choice for page and component tests; or
- the global fetch: `mockFetchOnce(...)` from
  `@kari/shared/services/test-helpers` (`vi.stubGlobal("fetch", ...)`), the
  usual choice for service tests, with `setupServiceTestHooks()` (or your
  own `vi.unstubAllGlobals()` in `afterEach`) to put the guard back.

`vi.spyOn(globalThis, "fetch")` works too; the global `restoreAllMocks()`
removes the spy. A fetch that lands after a file's last test fails the file
in `afterAll`. `XMLHttpRequest` uploads are not guarded; stub them with
`stubXhr` from the same helpers.

`npm run typecheck` type-checks app code, tests and the vite configs
(`tsc -b`; every project sets `noEmit`, so nothing is written). CI's
Frontend job runs it as its own step, so a type error is named rather than
buried in a build failure. `npm run typecheck:e2e` covers the Playwright
specs plus the plain-`.mjs` node scripts, which are a separate TS project
(`ui/tsconfig.e2e.json`, at the `ui/` root rather than under `e2e/`); it
prints `e2e types OK` on success, since `tsc` itself is silent.
`npm run typecheck:all` runs both, and is what `test:coverage` calls.

## Mocking `useAdminToken`

Admin tests that need the token hook mocked load the shared double,
`ui/apps/admin/src/hooks/mock-admin-token.ts`, as the mock factory:
`vi.mock("../hooks/use-admin-token", () => import("../hooks/mock-admin-token"))`.
Don't hand-roll `useAdminToken: () => async () => "token"`. The real hook
returns the same getter on every render, and code may rely on that by
putting the getter in an effect's dependencies (the assistant's
availability check does); a mock that builds a fresh function per render
re-runs such effects on every render and the test hangs or flakes (#876).
The double returns one shared `vi.fn` getter (`mockAdminGetToken`, resolving
`"token"`), which a test can import to assert it was passed along.

## What CI runs

`.github/workflows/ci.yml` runs the lint, typecheck, test, build and
coverage commands from CLAUDE.md's list on each pull request, and a
`coverage` job posts a whole-codebase coverage comment on the PR (per-file
breakdown in the job summary). Coverage is measured over ALL source files,
not a curated subset — don't narrow the scope.

The dev-loop and AWS commands in that list are NOT run by CI (`dev.sh`,
`setup-worktree.sh`, `npm run dev`, `cargo watch`, `aws sso login`,
`sync_s3_prod_to_test.sh`), so a breakage there shows up locally or not
at all. Two near-misses worth knowing: `npm run preview` IS covered,
because the e2e job's Playwright `webServer` runs
`npm run build:test && npm run preview`; and `setup-worktree.sh` is
covered only by its test harness (`scripts/setup-worktree-test.sh`), not
by being run for real.

## The coverage ratchet

Thresholds are floors pinned just below current numbers:

- UI: `coverage.thresholds` in `ui/vitest.config.ts`
- API: `--fail-under-lines` in the coverage CI job

When coverage rises meaningfully, bump the floors in the same PR — never
lower them to make a PR pass.

The UI ratchet has two layers, and both are load-bearing: whole-run floors,
plus a group keyed by workspace glob — `apps/public/src/**`,
`apps/admin/src/**`, `packages/shared/src/**`. Vitest's glob groups do not
partition the run (it checks every glob's matches AND, separately, every
measured file against the top-level numbers), so the groups stop one
workspace's regression hiding behind another's headroom while the whole-run
floors stay the backstop for any file no glob names — a fourth workspace
would otherwise be policed by nothing.
`ui/test/config/coverage-thresholds.test.ts` pins that shape.

The PR coverage comment carries a row per workspace plus the total, which
is the number to bump a floor from — never a local one (#398).

When two open PRs both bump the floors, CLAUDE.md's Parallel Sessions
section has the rule for resolving the conflict.
