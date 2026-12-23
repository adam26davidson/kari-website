# Visual Checks — reference detail

CLAUDE.md carries the requirement and the three steps every UI change must
run. This file is the reference detail: the script's flags, what CI's
review job needs, and how to reproduce something it reported.

## The capture script

`node e2e/screenshots.mjs`, run from `ui/` with the dev stack up. Add
`--routes /,/haiku` to limit it to affected pages; `--base-url` to target a
non-default server.

It defaults to `http://localhost:5174`, the ADMIN dev server, which proxies
everything outside `/admin` to the public one — so a single origin serves
both apps, as the deployed site and `npm run preview` do. Against a
`dev.sh` stack whose vite ports were bumped, pass the admin port it printed.

The `in ui/` is load-bearing, and it applies to any ad-hoc Playwright probe
you write too: Node resolves `@playwright/test` upward from the SCRIPT's
own directory, not from the cwd, so a probe dropped in `/tmp` or at the
repo root dies with `ERR_MODULE_NOT_FOUND` instead of finding
`ui/node_modules`. Put throwaway probes under `ui/e2e/` and run them from
`ui/` — and delete them when done: `ui/tsconfig.e2e.json` type-checks
every `.mjs` there, and `npm run test:coverage` runs that check, so a
leftover probe with type errors fails the pre-push command. A probe is the
fallback for a one-off look; a state worth seeing on every UI PR belongs
in the named-states list instead (below), where CI's review sees it too.

Full-page desktop + tablet + mobile PNGs land in `ui/e2e/screenshots/`, and
the script asserts no horizontal overflow at each captured width plus a few
assert-only widths (exits non-zero, naming the widest element, if a page
overflows). Admin pages (lists, editors, image cleanup) are captured too,
and need no credentials: since #266 the dev and test bundles sign
themselves in, so a machine with no Auth0 credentials captures exactly what
CI does. The admin pages are captured in their own browser context, so the
public pages are still photographed as a visitor sees them.

## Named states

A plain capture photographs each page as it loads, so UI that only exists
after an interaction or while the network misbehaves — a dialog, a
popover, a load-error card, the loading overlay — would never be in a
screenshot. `ui/e2e/screenshot-states.mjs` holds a short, explicit list of
named states (#424). After a route's own capture, each of its states is
captured from a fresh navigation as `<page>.<state>.<viewport>.png`, where
`<page>` is the route's usual filename stem. Today's list:

- `admin-haiku-list.delete-dialog` — the delete confirmation, opened and
  left unanswered
- `admin-haiku-list.load-error` — the haiku list request stubbed to 502
- `admin-haiku-list.loading` — the same request held open, so the loading
  overlay stays up
- `admin-other-works-editor.link-bubble` — the link actions bubble, opened
  on the link `e2e/seed.mjs` puts in the seeded post

A state is captured at the device size only — one viewport-height, never
grown or tiled, since the route's own capture already covers the full
page — and it runs at the assert-only widths too. The script writes
`named-states.md` beside the PNGs, one line per captured state saying what
it shows on purpose; CI's reviewer reads it first, so an intended failure
is not reported as a broken page. `node e2e/screenshots.mjs --list` (with
or without `--routes`) prints the whole plan as JSON and exits without
starting a browser or touching `e2e/screenshots/`.

To add a state, add an entry to `CAPTURE_STATES`: the `page` it belongs to
(a default route entry's `name`), a kebab-case `state`, a one-sentence
`intent`, and one or both hooks — `before(page)` runs before navigation
(`page.route` stubs: fulfil with an error, or never answer), `after(page)`
runs once the page has loaded (clicks). Every stub is removed after the
state's capture. The rules, also in the module's header:

- Keep the list short: each state adds three PNGs to a review billed to
  the maintainer's subscription. `ui/test/config/screenshot-states.test.ts`
  caps it; raising the cap is a deliberate decision.
- A hook may open destructive UI but must never answer it, and must leave
  nothing saved — every route and width shares one seeded stack.
- Hold a route rather than throttle the network, and give a held state
  `waitUntil: "load"` (`networkidle` never comes while a request hangs).
- Route handlers must be stateless: the dev bundle's StrictMode runs
  effects twice, so a stubbed request can arrive twice.
- Name an `overflowScope` for anything that opens an overlay. The page
  check compares the document's scroll width with the viewport, which a
  `position: fixed` element never widens; a scope adds a check that the
  element lies inside the viewport and holds its own contents. A state
  with no scope is covered for page-level overflow only.

## CI's visual review

CI runs the same check on PRs touching `ui/**`
(`.github/workflows/visual-review.yml`): it captures the same screenshots
against the seeded e2e stack and Claude reviews them, posting an advisory
sticky PR comment (needs the `CLAUDE_CODE_OAUTH_TOKEN` repo secret, from
`claude setup-token` — usage draws from the Claude Pro/Max subscription,
deliberately never API credits; skips with a notice when absent).

Advisory means treat findings as a reviewer's notes — address or create
github issues for them, but the job never blocks a merge.

The Claude step occasionally fails without a usable result (#375; the
cause is unknown and the action hides its output on a public repo). It is
retried once. If both attempts fail, the sticky comment is replaced by one
headed `## Visual review did not complete`, naming the commit and each
attempt's result summary and linking the run; the check stays red. That
comment lists no findings and is not a clean result: no screenshots were
reviewed. Re-run the workflow (or push a commit — an empty one will do) to
get a real review.

To reproduce a finding CI reported, download the exact images the reviewer
saw rather than recreating them locally:

```
gh run download <run-id> -n visual-review-screenshots
```

## Admin-only changes

Nothing special any more: run the capture, read the `admin-*.png` files,
and judge the change you actually made. Local capture and CI's see the same
pages (#266 removed the credential gate that used to make local runs
public-pages-only).

Two things to know about what the admin captures show. The fake session's
user is named "Kari", so the sidebar avatar and the home editor's greeting
render a plausible name rather than an empty one. And the API behind them
is the local seeded stack, so lists show fixture content, not a real
bucket's.

If a capture shows the sign-in screen instead of the admin shell, the
bundle was built without `VITE_AUTH_MODE=fake` — you are pointing at a
staging/production build, not a dev or test one.
