# Dependency Management

Reference detail for this repo's dependency policy. CLAUDE.md points here
before you add, remove or upgrade a dependency by hand, and whenever
`npm ci` warns or fails to resolve.

## Install scripts (`allowScripts`)

npm 12 (what recent Node ships locally) blocks a dependency's install
scripts unless `allowScripts` in `ui/package.json` covers it, and ends the
install with a warning naming everything it skipped.

Every dependency that ships one is recorded there as `false` — reviewed and
denied, not overlooked:

- `browser-tabs-lock`'s only `console.log`s a banner (the `@fortawesome/*`
  entries that sat beside it left with the packages themselves in #780 —
  nothing had imported them since #793 swapped the public header's icon
  for an inline SVG)
- `@swc/core`'s quietly swaps in a `@swc/wasm` fallback we would rather
  fail loudly without

(`esbuild`'s entry retired with #529: vite 8 bundles rolldown, so esbuild is
no longer in the tree at all — and rolldown's own platform binaries ship
script-free.)

Nothing needs to run, so `npm ci` is warning-free. That is the point of
recording them: a warning appearing again means a NEW script arrived.
Review it — `npm install-scripts ls` lists it — then
`npm install-scripts deny <pkg>` (or `approve <pkg>`, if it genuinely must
run) and commit the `package.json` change.

Never silence it with `--dangerously-allow-all-scripts`.

CI is on Node 22 / npm 10, which predates the field and ignores it, so this
is about local output and local intent.

## The eslint-plugin-jsx-a11y peer override

`overrides` in `ui/package.json` pins `eslint-plugin-jsx-a11y`'s `eslint`
peer to `$eslint` (whatever the root resolves). Without it `npm ci` fails
`ERESOLVE`: the plugin's last release (6.10.2, October 2024) declares
`eslint@^3 || … || ^9`, and this package is on eslint 10.

The plugin itself runs fine under 10 — `jsx-a11y/alt-text`, the one rule
the config enables, still fires; #528 tracks removing the override once
upstream ships a release that accepts eslint 10. This is a stale peer
RANGE, not a stale plugin, so prefer the override to dropping the plugin
(that would silently lose the alt-text check).

Don't reach for `--legacy-peer-deps` — it would have to be threaded through
every `npm ci` in CI.

## Undeclared (phantom) imports

npm hoists every workspace's dependencies into one `ui/node_modules`, so
an import of a package the importing workspace never declared still
resolves, until a lockfile shift moves the transitive it was borrowing
(#167 shipped three such Tiptap imports). `npm run lint` catches this with
`import-x/no-extraneous-dependencies` (`eslint-plugin-import-x`, #510),
configured in `ui/eslint.config.js` with two scopes:

- Workspace source (`apps/*/src/**`, `packages/*/src/**`) is checked
  against its own workspace manifest plus the root one. The root holds
  only devDependencies, and those (vitest, testing-library) may be
  imported only from test files: `**/*.test.{ts,tsx}`,
  `packages/*/src/test/**`, `**/*test-helpers.{ts,tsx}` and
  `**/mock-*.{ts,tsx}`.
- Everything else (`ui/test/**`, `ui/e2e/**`, `ui/scripts/**`, the vite
  configs, root config files) may import anything any workspace
  manifest declares.

Type-only imports are checked too (`includeTypes`). An import that does
not resolve at all is skipped; `tsc` reports that one.
`ui/test/config/undeclared-imports.test.ts` pins phantom shapes that must
stay red, so a resolver regression cannot turn the rule into a no-op.

The fix for a report is to declare the package in the importing
workspace's `package.json`, never to whitelist it or add a disable
comment. The rule does not police the public/admin split (`@kari/*`
imports count as internal); `ui/test/config/app-boundaries.test.ts` does.

## Vulnerability audit (CI, advisory)

The Frontend CI job runs `npm audit --omit=dev --audit-level=high` right
after `npm ci` and writes its report to the job summary (#462). It never
blocks: the step has `continue-on-error`, so the job stays green and
the step's own status is not a reliable signal. A finding — or the audit
endpoint being unreachable — shows up as a `npm audit --omit=dev exited`
warning annotation on the run and in the job summary's report. Look
there, not only at the Dependabot alerts tab, which has missed
advisories `npm audit` reports (#285). Dev-scope findings are out of
this step's scope (#1188, #1288). Making it blocking is an open
maintainer decision.

## Renovate

Dependency updates are managed by Renovate (`renovate.json`); non-major
updates auto-merge once CI passes. The exception is a package still below
1.0.0, where a "minor" bump is breaking by convention (cargo and npm
alike): those are labelled `major-update` and wait for a human, while 0.x
patch bumps still auto-merge.

To validate `renovate.json`, pin the version:

```
npx --yes --package renovate@latest renovate-config-validator renovate.json
```

A bare `--package renovate` can resolve a stale cached major that rejects
current config keys (a renovate 37 in the npx cache rejected
`managerFilePatterns`).

A successful run first prints `WARN: RE2 not usable, falling back to
RegExp` and about 20 lines of `Cannot find module
'./build/Release/re2.node'` stack. That is expected: npm skips install
scripts for the npx cache install too, so renovate's native `re2`
dependency is never built (the `allowScripts` list above only covers
`ui/`). Judge the run by the exit code and the closing `INFO: Config
validated successfully` line, not by the stack. The one real caveat is
the one the warning states: regex validation runs on JavaScript's
`RegExp`, not RE2, so a pattern in the `customType: "regex"` manager
that RE2 would reject can still pass here. If you changed one of those
patterns, keep it to syntax both engines accept (no lookarounds or
backreferences). Don't make the warning go away by letting the script
run — the rule under "Install scripts" applies here as well.
