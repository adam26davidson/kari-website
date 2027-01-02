import { includeIgnoreFile } from "@eslint/compat";
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import jsxA11y from "eslint-plugin-jsx-a11y";
import tseslint from "typescript-eslint";
import importX from "eslint-plugin-import-x";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Single source of truth for "generated, not source": .gitignore. Everything
// git is told to ignore -- `dist` from `npm run build`, `coverage` from
// `npm run test:coverage`, the Playwright artifact directories -- is also
// lint input otherwise, because `npm run lint` runs eslint over the whole
// package. That bites hardest with --report-unused-disable-directives: the
// coverage reporter emits vendored scripts carrying `/* eslint-disable */`
// headers, which that flag reports as errors. Deriving the list here keeps it
// from drifting out of sync with .gitignore;
// test/config/eslint-config.test.ts asserts the derivation.
const gitignorePath = fileURLToPath(new URL(".gitignore", import.meta.url));

// Undeclared (phantom) imports (#167, #510). npm hoists every workspace's
// dependencies into one ui/node_modules, so an import of a package the
// importing workspace never declared still resolves -- until a lockfile
// shift moves the transitive it was borrowing. import-x's
// no-extraneous-dependencies checks each import against the nearest
// package.json merged with every `packageDir` manifest. Two option sets:
//
// - Workspace source (apps/*/src, packages/*/src): its own manifest plus
//   the root, whose devDependencies (vitest, testing-library) are allowed
//   only from the test files globbed in `testFiles`.
// - Everything else (test/, e2e/, scripts/, vite configs, root config
//   files): every manifest, devDependencies allowed, since those files
//   legitimately reach packages only a sub-workspace declares.
//
// Paths are absolute because the rule resolves a relative `packageDir`
// against the process cwd, which editors do not set to ui/; for the same
// reason every `testFiles` glob starts with `**/`. An import that
// does not resolve at all is silently skipped (that is tsc's job), so
// test/config/undeclared-imports.test.ts pins cases that must stay red.
const uiRoot = fileURLToPath(new URL(".", import.meta.url));
const workspaceDirs = JSON.parse(
  readFileSync(new URL("package.json", import.meta.url), "utf-8"),
).workspaces.flatMap((pattern) => {
  const parent = new URL(`${pattern.replace(/\/\*$/, "")}/`, import.meta.url);
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => fileURLToPath(new URL(`${entry.name}/`, parent)));
});
const testFiles = [
  "**/*.test.{ts,tsx}",
  "**/packages/*/src/test/**",
  "**/*test-helpers.{ts,tsx}",
  "**/mock-*.{ts,tsx}",
];

export default tseslint.config(
  includeIgnoreFile(gitignorePath),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.es2022,
      },
    },
    plugins: {
      "react-refresh": reactRefresh,
      "jsx-a11y": jsxA11y,
    },
    rules: {
      // react-hooks v6+ added React-Compiler-derived rules to "recommended".
      // `set-state-in-effect` flags the fetch-on-mount pattern (set loading
      // state, fetch, set data in an effect) used throughout this codebase;
      // restructuring those data flows is beyond this lint migration, and the
      // rule did not exist in the previous setup (react-hooks v4), so turning
      // it off preserves the old rule intent.
      "react-hooks/set-state-in-effect": "off",
      "jsx-a11y/alt-text": "error",
      "no-console": ["error", { allow: ["warn", "error"] }],
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    // A config object of its own, carrying only this rule, so the .mjs
    // scripts get it without inheriting the TS/React rule set above.
    files: ["**/*.{ts,tsx,js,mjs}"],
    plugins: { "import-x": importX },
    rules: {
      "import-x/no-extraneous-dependencies": [
        "error",
        { packageDir: [uiRoot, ...workspaceDirs], includeTypes: true },
      ],
    },
  },
  {
    files: ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"],
    rules: {
      "import-x/no-extraneous-dependencies": [
        "error",
        {
          packageDir: [uiRoot],
          includeTypes: true,
          devDependencies: testFiles,
        },
      ],
    },
  },
);
