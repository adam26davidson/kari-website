# Local Development

Reference detail for running this repo locally. CLAUDE.md carries the
command list and the standing rules; this file is what you read before
starting a dev stack, running `test:e2e` locally, or working in a fresh
worktree.

## Fresh worktree setup

Nothing installable is shared from the main clone, so run
`./scripts/setup-worktree.sh` before ANY UI command in a new worktree. It
installs `ui/node_modules` (`npm ci`, up to a minute on a cold npm cache)
and the Playwright chromium build the visual check needs. Without it,
tests and lint die with `command not found`, and `node e2e/screenshots.mjs`
with `ERR_MODULE_NOT_FOUND`, before any of them do real work.

Re-running is cheap and safe: it skips `npm ci` when `ui/node_modules`
already matches the lockfile, and Playwright's browsers live in a cache
outside `node_modules` (`~/.cache/ms-playwright`), so that step is a quick
no-op unless the machine is fresh or Playwright was bumped. Pass `--force`
to reinstall dependencies regardless.

Changing this script, or `dev.sh`'s delegation to it? Re-run the tests:
`bash scripts/setup-worktree-test.sh`.

## The dev stack (`./scripts/dev.sh`)

`./scripts/dev.sh` starts a local S3 (RustFS), seeds it, starts the API,
and starts both UI dev servers (public and admin). `--aws` targets the
real test bucket via SSO instead of the local S3.

It runs `setup-worktree.sh` first, so a stack always starts against
lockfile-matching dependencies; that script's skip check keeps a warm start
cheap.

Stacks are per-worktree: compose's directory-based project naming keeps
each worktree's S3 container separate, and dev.sh uses the default ports
(S3 9000, API 3000) when free but picks free ports otherwise (override
with `KARI_S3_PORT` / `KARI_API_PORT`; `KARI_S3_PORT=0` means
ephemeral). It prints the API and S3 URLs at startup and wires them into
the UI/API via env vars, so N stacks can run in parallel and `docker
compose down` in one worktree never touches another's stack. The two vite
servers take 5173 / 5174 unless those are taken; their real URLs arrive on
the `stack ready:` line below.

A second stack needs its own worktree: vite 8 refuses a second dev server
for the same project directory ("Found another Vite dev process for this
project"), and the S3 container is per-worktree too.

### Waiting for the stack, and stopping it

Two plain-text lines, at the start of a line and uncoloured, are there for
a script or agent driving the stack (#474):

```
stop with: kill 12345
...
stack ready: api=http://localhost:3000 ui=http://localhost:5173/ admin=http://localhost:5174/admin/ s3=http://localhost:9000/kari-e2e
```

- **Wait on `stack ready:`.** It is printed once, only after the API
  answers `GET /health` with 200 AND both vite servers are listening, and
  it carries the ports they actually got. Redirect the output to a log
  and wait with `grep -q '^stack ready:' <log>`. Do not wait on the
  `Dev stack for ...` banner — it is printed before an API build that can
  take minutes — nor on vite's own `Local:` lines (ANSI-coloured even in a
  file), nor on `grep error`, which matches crate names such as
  `thiserror` scrolling past during the build.
- **`/health` is the "is the API up" probe**, and it is a dependency
  probe: it reads and writes the bucket (cached for 60s), so 200 means the
  API and its bucket both work. With a broken bucket the ready line never
  prints, which is the point.
- **`screenshots.mjs --base-url`** is the origin of the `admin=` URL (e.g.
  `http://localhost:5174`).
- **Stop with the `stop with:` line's command.** That pid is `dev.sh`
  itself: SIGTERM (or Ctrl-C) runs its teardown — API, both vite servers,
  the local S3 container — and exits 0. Signal that pid, not a wrapper
  shell or pipeline you launched it through (a harness's background-task
  handle is usually one of those, #559 / #849), and never `pkill -f
  dev.sh`, which can match your own shell. A server that dies on its own
  still ends the stack with that server's exit status.
- **Budget for a cache miss.** With the API binary cached the line comes
  within seconds; on a miss (any `api/` change, a new rustc, a pruned
  cache) the build can take 5–25 minutes. Give a backgrounded stack a
  timeout to match, not a 600s default that kills it mid-build. dev.sh
  itself never gives up waiting: no line yet just means not ready yet.

The vite ports come from a small dev-only plugin
(`ui/vite-dev-port-file.ts`): `dev.sh` exports `KARI_DEV_PORT_DIR`, a
private temp dir it removes on exit, and each dev server writes the port it
bound to `<public|admin>.port` there. With the variable unset — plain
`npm run dev` — the plugin does nothing. The line is printed once; a vite
restart onto a different port is not re-announced.

### The API binary is cached across worktrees

dev.sh starts the API through `scripts/dev-api.sh` (#304), not `cargo
run`. That script hashes everything the binary is built from — every
non-ignored file under `api/` in this worktree (uncommitted edits
included), `rustc -Vv`, the `dev-auth` feature and `RUSTFLAGS` — and runs
the binary cached under that hash in
`~/.cache/kari-website/api/bin/<hash>/`, shared by every worktree:

- **Hit** (some worktree already built this exact `api/`): the API starts
  at once, with no cargo at all. This is the normal case for a UI-only
  worktree.
- **Miss**: it builds into one shared target dir
  (`~/.cache/kari-website/api/target`) under a lock, so third-party crates
  are compiled once for every worktree and only the API crate itself is
  rebuilt — always from scratch, because cargo's freshness check for a
  local crate is mtime-based and would otherwise trust another
  worktree's artifacts. A second worktree that misses while a build runs
  prints `Waiting for another worktree's API build to finish...` and then
  waits; if it wanted the same source it gets that build for free. The
  very first build on a machine is still a full cold one (minutes).

Because a miss always rebuilds the API crate from scratch, without
incremental state, restarting `dev.sh` after editing API source costs a
full crate compile (about 10s on the dev host) rather than an incremental
one. For API work, keep using `cargo watch -x 'run --features
dev-auth'` in `api/`, which builds in the worktree's own `api/target`.

Knobs: `KARI_API_CACHE_DIR` moves the cache (it defaults under
`$XDG_CACHE_HOME` when that is set); `KARI_API_CACHE_KEEP` is how many
binaries are kept, most recently used first (default 3, about 300 MB
each); `KARI_API_CACHE_MAX_MB` is the size above which the shared target
is wiped before the next build (default 4000 — a fresh one measured 1.7G,
so this leaves room for a few dependency bumps). Deleting the whole cache
dir is always safe — the next stack just rebuilds. Never point your own
`CARGO_TARGET_DIR` at it: only `dev-api.sh`, holding its lock, may write
there.

## Dev servers

- `npm run dev` starts the PUBLIC site's dev server. Like the rest of the
  local toolchain it targets the local S3 + localhost:3000 API from
  `.env.development`; the real AWS test bucket is opt-in via
  `./scripts/dev.sh --aws` — no vite mode silently reads AWS.
- `npm run dev:admin` starts the ADMIN app's dev server on its own port
  (5174 by default, so two vites can run side by side). It is a separate
  app, so plain `npm run dev` does not start it — `dev.sh` does, alongside
  the public one.

### The admin dev server proxies the public site

The admin editors embed a live preview of the public page they edit in a
same-origin iframe (#239). A built `ui/dist` and the deployed vhost are
already single-origin (`/admin*` → the admin app, everything else → the
public app), but two dev servers are two origins, so on 5174 alone the
pane would load `/` and get the ADMIN index — an admin app inside the
admin app.

So `ui/apps/admin/vite.config.ts` proxies everything NOT under `/admin`
to `http://localhost:5173`, making 5174 behave like the deployed host.
This needs BOTH dev servers up, which is what `./scripts/dev.sh` starts;
`npm run dev:admin` on its own leaves the preview pane showing its
"Couldn't show the preview" notice (the proxied frame request 502s with
nothing on 5173; Try again works once the public server is up). The public
port is hardcoded, so in a parallel stack whose public vite got bumped to
5175 the pane frames the *first* stack's site — only the pane, nothing
else.

One visible side effect: `http://localhost:5174/` now serves the public
site rather than redirecting to `/admin/`. Go to
`http://localhost:5174/admin/` for the admin app (`/admin` without the
trailing slash 404s on the dev server, with or without this proxy).

### Signing in locally

You don't. Since #266 a local dev stack signs you into the admin
automatically: `ui/.env.development` sets `VITE_AUTH_MODE=fake`, so the
admin app mounts a fake Auth0 session (`apps/admin/src/auth/fake-auth.tsx`)
that hands out a static dev token, and `./scripts/dev.sh` runs the API with
`--features dev-auth` and `KARI_DEV_AUTH=1` so it accepts that token as an
admin. No Auth0 credentials, no login round trip, no redirect.

Both halves are compile-time gated and neither reaches a deployed
artifact: the cargo feature is not a default and `deploy.yml`'s
`cross build --release` never asks for it, and vite folds the fake branch
away when `VITE_AUTH_MODE` is unset (it is unset in `.env`, `.env.staging`
and `.env.production`). CI greps both the release feature set's binary and
the production bundle to keep that true.

To exercise the REAL Auth0 login against the same stack — dev auth is
additive, so the API validates real JWTs exactly as before:

```
VITE_AUTH_MODE=auth0 ./scripts/dev.sh
```

The admin app's Auth0 callback is `<origin>/admin`, so a real login needs
the port it comes up on allowlisted in the Auth0 application. The default
5174 IS allowlisted (#633: callback `http://localhost:5174/admin`, logout
URL and web origin `http://localhost:5174`). A parallel stack that vite
bumps to 5175 is NOT, and fails there with a callback mismatch until
someone adds that origin too (#630). A fixed default port is what makes
that one-time allowlisting possible at all.

## `npm run preview`

`npm run preview` serves a built `ui/dist` on 4173. NOT `vite preview`:
`ui/scripts/serve.mjs` stands in for it because the merged dist needs two
SPA fallback documents (`/admin*` gets the admin one). It is the permanent
local mirror of the deployed nginx vhost's fallback rule, not a stopgap —
running real nginx would make docker a prerequisite of `preview`,
`test:e2e` and the visual-review job without testing the actual
(out-of-repo, hand-maintained) vhost. The two are kept in step by hand:
change the rule in `serve.mjs` and the vhost needs the matching change.

## e2e prerequisites

`npm run test:e2e` seeds a local S3, builds the test-mode bundle, previews
it, and runs smoke, visitor AND admin journeys — all of them credential-free
since #266, because the test bundle signs itself in. The one exception is
`admin-auth0-login.spec.ts`, a single real-Auth0 login smoke that runs only
when `E2E_AUTH0_USERNAME` / `E2E_AUTH0_PASSWORD` are set, as they are in CI.
The stack is fully local and hermetic — no AWS account or shared bucket.

Two things must be running:

1. a throwaway RustFS standing in for S3, on host port 9000 (the default):
   `docker compose up -d --wait s3` (defined in `docker-compose.yml`)
2. the API on localhost:3000: `cargo run --features dev-auth` in `api/`
   (its `.env` already targets the local S3 and already sets
   `KARI_DEV_AUTH=1`; run `node e2e/seed.mjs` in `ui/` first so the bucket
   exists for the API's health probe). Without `--features dev-auth` the
   API rejects the bundle's dev token and every admin journey fails on an
   unauthorized list fetch.

A dev stack started by `./scripts/dev.sh` satisfies both prerequisites when
it got the default ports (it prints which ports it chose). Against a stack
on non-default ports, export `VITE_S3_URL` / `VITE_API_URL` when running
`test:e2e` — env vars override `.env.test` for the seeds, specs, and the
built bundle alike.

CI starts both itself; `ui/e2e/seed.mjs` (re-run on every `test:e2e`) seeds
deterministic fixture content, so results never depend on what happens to
be in a real bucket.
