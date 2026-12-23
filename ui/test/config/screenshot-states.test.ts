import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// e2e/screenshots.mjs captures each route as it loads, plus a short list of
// named transient states (a dialog opened, a load failure stubbed) from
// e2e/screenshot-states.mjs (#424). The captures themselves need a browser
// and a seeded stack, so what is pinned here is the PLAN: `--list` prints
// it as JSON and exits before touching the browser or the output directory.
//
// Driven as a subprocess rather than imported: tsconfig.test.json has no
// allowJs, so importing the .mjs would fail `npm run typecheck`.

const UI_ROOT = path.resolve(fileURLToPath(import.meta.url), "../../..");
const SCRIPT = path.join(UI_ROOT, "e2e", "screenshots.mjs");
const OUTPUT_DIR = path.join(UI_ROOT, "e2e", "screenshots");

interface PlannedState {
  state: string;
  intent: string;
  stem: string;
}

interface Plan {
  viewports: string[];
  targets: { route: string; name: string; states: PlannedState[] }[];
}

// Each `--list` spawn boots node and imports playwright: ~0.5 s on CI, but
// 1.7-2.8 s on a loaded machine, so a test that spawns three would blow
// vitest's default 5 s. Same explicit budget preview-server.test.ts gives
// its subprocess.
const SPAWN_BUDGET_MS = 20_000;

function plan(...args: string[]): Plan {
  const stdout = execFileSync(process.execPath, [SCRIPT, ...args, "--list"], {
    cwd: UI_ROOT,
    encoding: "utf8",
  });
  return JSON.parse(stdout) as Plan;
}

function statesOf(p: Plan): (PlannedState & { name: string })[] {
  return p.targets.flatMap((t) =>
    t.states.map((s) => ({ ...s, name: t.name })),
  );
}

describe("screenshots.mjs --list", { timeout: SPAWN_BUDGET_MS }, () => {
  it("prints the plan without wiping the output directory", () => {
    // A sentinel in the directory the real capture wipes first: --list
    // must return before that wipe, or every vitest run would delete a
    // developer's captures.
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const sentinel = path.join(OUTPUT_DIR, `list-sentinel-${process.pid}.txt`);
    fs.writeFileSync(sentinel, "keep me");
    try {
      const p = plan();
      expect(p.viewports).toContain("mobile");
      expect(p.targets.length).toBeGreaterThan(0);
      expect(fs.existsSync(sentinel)).toBe(true);
    } finally {
      fs.rmSync(sentinel, { force: true });
    }
  });

  it("plans exactly the seeded named states, each under its page", () => {
    const stems = statesOf(plan())
      .map((s) => s.stem)
      .sort();
    expect(stems).toEqual([
      "admin-haiku-list.delete-dialog",
      "admin-haiku-list.load-error",
      "admin-haiku-list.loading",
      "admin-other-works-editor.link-bubble",
    ]);
  });

  it("names every state <page>.<state> with a safe, unique state name", () => {
    const p = plan();
    const states = statesOf(p);
    const defaultNames = new Set(p.targets.map((t) => t.name));
    const seen = new Set<string>();
    for (const s of states) {
      expect(s.stem).toBe(`${s.name}.${s.state}`);
      expect(s.state).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(p.viewports).not.toContain(s.state);
      expect(seen.has(s.stem)).toBe(false);
      seen.add(s.stem);
      // A state's stem must never be mistaken for a default capture.
      expect(defaultNames.has(s.stem)).toBe(false);
      expect(s.intent.trim()).not.toBe("");
    }
  });

  it("plans a route's states only when that route is selected", () => {
    const haiku = statesOf(plan("--routes", "/admin/haiku")).map(
      (s) => s.state,
    );
    expect(haiku.sort()).toEqual(["delete-dialog", "load-error", "loading"]);
    expect(statesOf(plan("--routes", "/"))).toEqual([]);
    const editor = statesOf(
      plan("--routes", "/admin/other-works/seed-blog-1"),
    ).map((s) => s.state);
    expect(editor).toEqual(["link-bubble"]);
  });

  it("keeps the list short", () => {
    // Each state adds three PNGs (one per captured width) to a CI review
    // billed to the maintainer's subscription, and the list is a
    // visual-check surface, not an e2e suite (#424). Raising this cap is a
    // deliberate decision, not a way to make a new entry fit.
    expect(statesOf(plan()).length).toBeLessThanOrEqual(6);
  });
});
