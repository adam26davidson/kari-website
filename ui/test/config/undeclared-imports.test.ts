import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// eslint.config.js enables import-x/no-extraneous-dependencies so that an
// import of a package the importing workspace does not declare -- a phantom
// dependency that only resolves because npm hoisted someone else's
// transitive into ui/node_modules -- fails `npm run lint` (#167, #510).
//
// The rule silently skips any import it cannot resolve, so a resolver
// regression would make it pass everything. The "reports" table is the
// guard against that: each row is a real phantom shape that must stay red.
// The "stays quiet" table pins the scoping (workspace source vs. root-level
// tooling files, test-only devDependencies) so it cannot drift stricter
// either. Probe paths need not exist: ESLint lints the text as if it lived
// there, and resolution starts from that directory.
const RULE = "import-x/no-extraneous-dependencies";

const eslint = new ESLint();

async function ruleMessages(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((message) => message.ruleId === RULE);
}

describe("undeclared (phantom) import lint rule", () => {
  // Lives in the node-environment "config" project (see vitest.config.ts):
  // it drives ESLint's API and never touches the DOM.
  it("runs in a node environment, without a DOM", () => {
    expect(typeof document).toBe("undefined");
  });

  it.each([
    // #167: a transitive of @tiptap/starter-kit, allowed scope, undeclared.
    ["apps/admin/src/probe.ts", `import "@tiptap/core";`, "@tiptap/core"],
    [
      "apps/admin/src/probe.ts",
      `import type { Editor } from "@tiptap/core";\nexport type E = Editor;`,
      "@tiptap/core",
    ],
    // Declared by a sibling workspace only.
    ["apps/public/src/probe.ts", `import "dompurify";`, "dompurify"],
    ["apps/public/src/probe.ts", `import "uuid";`, "uuid"],
    // Declared by both apps, not by shared.
    ["packages/shared/src/probe.ts", `import "react-dom";`, "react-dom"],
    [
      "packages/shared/src/probe.ts",
      `export const load = () => import("react-dom");`,
      "react-dom",
    ],
    // A root devDependency in shipped (non-test) source.
    ["apps/admin/src/probe.ts", `import "vitest";`, "vitest"],
    // A hoisted transitive declared by no manifest at all.
    [
      "test/config/probe.test.ts",
      `import "prosemirror-model";`,
      "prosemirror-model",
    ],
    ["e2e/probe.mjs", `import "prosemirror-model";`, "prosemirror-model"],
  ])("reports %s importing %j", async (filePath, code, pkg) => {
    const messages = await ruleMessages(filePath, code);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain(`'${pkg}'`);
    expect(messages[0].severity).toBe(2);
  });

  it.each([
    ["apps/admin/src/probe.ts", `import "@tiptap/react";`],
    // A peerDependency of shared.
    ["packages/shared/src/probe.ts", `import "react";`],
    ["apps/public/src/probe.ts", `import "@kari/shared/models";`],
    [
      "apps/admin/src/probe.test.ts",
      `import "vitest";\nimport "@testing-library/react";`,
    ],
    // The test-support carve-outs for root devDependencies.
    ["packages/shared/src/test/probe.ts", `import "vitest";`],
    ["apps/admin/src/probe-test-helpers.tsx", `import "vitest";`],
    ["apps/admin/src/hooks/mock-probe.ts", `import "vitest";`],
    // Root-level files may use packages a sub-workspace declares.
    ["test/config/probe.test.ts", `import "tailwindcss";`],
    ["test/probe.test.ts", `import "@kari/shared/services/site-settings";`],
    ["e2e/probe.mjs", `import "@aws-sdk/client-s3";`],
  ])("stays quiet on %s importing %j", async (filePath, code) => {
    await expect(ruleMessages(filePath, code)).resolves.toEqual([]);
  });

  // Editor integrations often run ESLint from the repo root, not ui/, and
  // the rule resolves relative globs against process.cwd() (ESLint's own
  // `cwd` option does not reach it), so lint in a child process started at
  // the repo root: every testFiles carve-out must still hold there.
  it.each([
    "packages/shared/src/test/probe.ts",
    "apps/admin/src/probe.test.ts",
    "apps/admin/src/probe-test-helpers.tsx",
    "apps/admin/src/hooks/mock-probe.ts",
  ])("stays quiet on %s when linted from the repo root", (relPath) => {
    const uiRoot = fileURLToPath(new URL("../../", import.meta.url));
    const child = spawnSync(
      process.execPath,
      [
        `${uiRoot}node_modules/eslint/bin/eslint.js`,
        "--format",
        "json",
        "--stdin",
        "--stdin-filename",
        `${uiRoot}${relPath}`,
      ],
      { cwd: `${uiRoot}..`, input: `import "vitest";\n`, encoding: "utf-8" },
    );
    const [result] = JSON.parse(child.stdout) as ESLint.LintResult[];
    expect(result.messages.filter((m) => m.ruleId === RULE)).toEqual([]);
  });
});
