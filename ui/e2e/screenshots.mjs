// Captures full-page screenshots of the public and admin pages for visual
// review — the "look at it" check that behavioral tests can't do
// (overflowing images, text blending into the background, broken mobile
// layouts).
//
// Two consumers, one script:
//   - Dev loop (see CLAUDE.md "Visual checks"): with the dev stack running
//     (`./scripts/dev.sh`), run `node e2e/screenshots.mjs` and inspect the
//     PNGs written to e2e/screenshots/.
//   - CI (.github/workflows/visual-review.yml): runs it against the
//     test-mode preview and has Claude review the PNGs on each UI PR.
//
// Admin pages (lists, editors deep-linked to seeded fixture items, image
// cleanup) are captured too, and need no credentials: the dev and test
// bundles sign themselves in (#266). They are still captured in their own
// browser context, so the public pages are photographed exactly as a
// visitor sees them.
//
// Usage:
//   node e2e/screenshots.mjs [--base-url http://localhost:5174] [--routes /,/haiku]
//   node e2e/screenshots.mjs [--routes ...] --list
//   SCREENSHOT_BASE_URL also sets the base URL (flag wins). --list prints
//   the capture plan (routes, viewports, named states) as JSON and exits
//   without starting a browser or touching e2e/screenshots/.
//
// The default base URL is the ADMIN dev server (5174), which proxies
// everything outside /admin to the public one — so one origin serves both
// apps, the way the deployed site and the preview build do. Point --base-url
// at the preview (4173) or at a dev.sh stack on other ports as needed.
//
// Each route is captured at desktop (1280px), tablet (834px), and mobile
// (390px) widths. Contexts request reduced motion (which the public
// site's fade-ins honour, #1058), animations are awaited in every frame and
// images are awaited, so captures are stable.
//
// Horizontal overflow — the page being wider than the viewport — is also
// asserted programmatically at every captured width, plus a few extra
// assert-only widths (no PNGs) chosen to sweep the tablet danger band.
// The check runs at the real device size, BEFORE the viewport growth
// described below, and a failure names the route, the width, and the
// widest offending element. Any overflow makes the script exit non-zero
// (after all captures are written).
//
// The app is a fixed-viewport layout (`.whole-page` is 100vh) whose content
// scrolls inside inner containers, so Playwright's `fullPage: true` alone
// would only capture the first viewport-height of every page. Before each
// capture the viewport is therefore grown until no scroll container still
// overflows, which pulls all below-fold content (long haiku/haiga lists,
// photography captions, admin lists) into view.
//
// A single tall PNG would defeat the purpose, though: image review (Claude
// reading the PNG, in the dev loop and in CI) downscales to ~1.15 megapixels,
// so a 10000px-tall capture arrives a couple hundred px wide and illegible.
// Tall pages are therefore sliced into sequential full-resolution tiles
// (<name>.<viewport>.1.png, .2.png, …) with a small overlap so nothing is
// lost on a cut line; pages that fit in one tile keep the plain
// <name>.<viewport>.png filename.
//
// Named states (e2e/screenshot-states.mjs, #424): a few routes are also
// captured in a transient state a plain load never shows — a dialog
// opened, a load failure stubbed, a request held in flight. Each is a
// fresh navigation after the route's own capture, photographed at the
// device size only (one <name>.<state>.<viewport>.png, never grown or
// tiled) and run through the same overflow check, scoped to the overlay
// it opens when the entry names one. named-states.md, written beside the
// PNGs, tells CI's reviewer what each state shows on purpose.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  CAPTURE_STATES,
  stateStem,
  validateStates,
} from "./screenshot-states.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.join(E2E_DIR, "screenshots");

/**
 * @typedef {{ route: string, name: string }} RouteEntry
 *   `route` is the URL path; `name` is the screenshot filename stem.
 */

/** The public routes. @type {RouteEntry[]} */
const PUBLIC_ROUTES = [
  "/",
  "/haiku",
  "/haiga",
  "/other-works",
  // The blog permalink page, deep-linked to the seeded post. It shipped
  // without a card and sat illegibly on the background photo for months
  // because no capture ever rendered it (#410).
  "/blog/seed-blog-1",
  "/photography",
].map((route) => ({ route, name: slug(route) }));

/**
 * The admin routes: every list page plus each editor, deep-linked to the
 * deterministic item seeded by e2e/seed.mjs so captures are stable
 * run-to-run. @type {RouteEntry[]}
 */
const ADMIN_ROUTES = [
  { route: "/admin/home", name: "admin-home-editor" },
  { route: "/admin/haiku", name: "admin-haiku-list" },
  { route: "/admin/haiku/seed-haiku-1", name: "admin-haiku-editor" },
  { route: "/admin/haiga", name: "admin-haiga-list" },
  { route: "/admin/haiga/seed-haiga-1", name: "admin-haiga-editor" },
  { route: "/admin/photography", name: "admin-photography-list" },
  {
    route: "/admin/photography/seed-photography-1",
    name: "admin-photography-editor",
  },
  { route: "/admin/other-works", name: "admin-other-works-list" },
  { route: "/admin/other-works/seed-blog-1", name: "admin-other-works-editor" },
  // The helper's panel, opened by the query parameter it supports for
  // exactly this reason (#214) — otherwise the capture would only ever show
  // the closed button, and the panel is the part worth reviewing. On the
  // e2e stack it has no API key, so this photographs the resting state.
  { route: "/admin/haiku?assistant=open", name: "admin-assistant-open" },
  { route: "/admin/background", name: "admin-background" },
  { route: "/admin/image-cleanup", name: "admin-image-cleanup" },
  // Staging-only section; the test-mode bundle sets VITE_SHOW_TEST_STATUS
  // so it renders here. VITE_COMMIT_SHA is unset in test builds, so what
  // is photographed is the page's off-test state: one paragraph saying
  // there is nothing to list, which is deterministic.
  { route: "/admin/whats-on-test", name: "admin-whats-on-test" },
];

const DEFAULT_ROUTES = [...PUBLIC_ROUTES, ...ADMIN_ROUTES];

/**
 * @typedef {{ name: string, width: number, height: number,
 *   assertOnly?: boolean }} Viewport
 *   `assertOnly` viewports run the horizontal-overflow assertion but write
 *   no PNGs — cheap sweeps of widths between the captured device sizes.
 */

/** @type {Viewport[]} */
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "tablet", width: 834, height: 1112 }, // iPad Air portrait
  { name: "mobile", width: 390, height: 844 },
  // Assert-only sweep of the 768–948px band where the header once
  // overflowed (#221) — neither 1280 nor 390 could see it.
  { name: "assert-768", width: 768, height: 1024, assertOnly: true },
  { name: "assert-850", width: 850, height: 1024, assertOnly: true },
  { name: "assert-950", width: 950, height: 1024, assertOnly: true },
];

/** @param {string} flag @returns {string | undefined} */
function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const baseUrl = (
  argValue("--base-url") ??
  process.env.SCREENSHOT_BASE_URL ??
  "http://localhost:5174"
).replace(/\/$/, "");

/** @param {string} route */
function slug(route) {
  return route === "/" ? "home" : route.replace(/^\//, "").replace(/\//g, "-");
}

/** @param {string} route @returns {RouteEntry} */
function toEntry(route) {
  const normalized = route.startsWith("/") ? route : `/${route}`;
  return (
    DEFAULT_ROUTES.find((entry) => entry.route === normalized) ?? {
      route: normalized,
      name: slug(normalized),
    }
  );
}

const explicitRoutes = argValue("--routes")?.split(",").map(toEntry);
const routes = explicitRoutes ?? DEFAULT_ROUTES;

// Unconditionally, so a malformed state fails before a browser starts.
validateStates(
  CAPTURE_STATES,
  DEFAULT_ROUTES.map((entry) => entry.name),
  VIEWPORTS.map((viewport) => viewport.name),
);

/**
 * The named states captured for a route: those of its default entry, and
 * none for an ad-hoc `--routes` path outside the defaults.
 *
 * @param {RouteEntry} entry
 * @returns {import("./screenshot-states.mjs").CaptureState[]}
 */
function statesFor(entry) {
  if (!DEFAULT_ROUTES.includes(entry)) return [];
  return CAPTURE_STATES.filter((state) => state.page === entry.name);
}

/**
 * Waits until every <img> on the page has finished loading, having first
 * promoted `loading="lazy"` images to eager.
 *
 * The promotion is what makes the wait terminate at all. A lazy image the
 * browser has decided not to fetch yet — one far below the fold, or inside a
 * collapsed container such as the background picker's `<details>`, which is
 * `display: none` while closed — never becomes `complete`, so waiting for it
 * would hang until the timeout no matter how long we waited. Promoting it
 * resumes the load immediately (setting `loading` to eager runs the spec's
 * lazy-load resumption steps), which is also what the capture needs: this
 * script screenshots the *whole* page, so an image left unloaded because it
 * was off-screen would be photographed blank.
 *
 * The predicate itself is unchanged and still fails a genuinely broken
 * image: a load error leaves the element `complete` with `naturalWidth === 0`
 * and `currentSrc` set, so the route times out rather than being quietly
 * captured. The `!img.currentSrc` arm passes elements with no source at all.
 *
 * Every frame, not just the top document: the admin editors embed the real
 * site in a "See it on your site" iframe (#239, #859), and its images are
 * part of what is photographed.
 *
 * @param {import("@playwright/test").Page} page
 */
async function waitForImages(page) {
  await Promise.all(page.frames().map((frame) => waitForFrameImages(frame)));
}

/** @param {import("@playwright/test").Frame} frame */
async function waitForFrameImages(frame) {
  await frame.waitForFunction(
    () => {
      const images = Array.from(document.images);
      // Re-promote on every poll, not once up front: the app may mount more
      // images (or swap a src) while we are waiting.
      for (const img of images) {
        if (img.loading === "lazy") img.loading = "eager";
      }
      return images.every(
        (img) => img.complete && (img.naturalWidth > 0 || !img.currentSrc),
      );
    },
    undefined,
    { timeout: 30_000 },
  );
}

/**
 * Waits for entrance animations (.fade-in) to finish so text isn't captured
 * mid-transition at partial opacity.
 *
 * In every frame, because `document.getAnimations()` sees only its own
 * document — awaiting the top page alone once photographed the admin
 * editors' site-preview iframe mid-fade: a see-through card over a sharp
 * background, and the home blurb (1s delay) not yet visible at all (#859).
 * The fade-ins now honour the context's `reducedMotion` (#1058), so under
 * this script's contexts there is normally nothing to wait for; the wait
 * stays as a backstop for any animation that is not gated that way.
 *
 * @param {import("@playwright/test").Page} page
 */
async function waitForAnimations(page) {
  await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame
          .evaluate(() =>
            Promise.all(document.getAnimations().map((a) => a.finished)),
          )
          .catch(() => {}),
      ),
  );
}

/**
 * Slack allowed before horizontal overflow counts as a failure, in px —
 * subpixel layout rounding can leave scrollWidth a hair past innerWidth
 * on perfectly healthy pages.
 */
const OVERFLOW_TOLERANCE = 2;

/**
 * Checks the page for horizontal overflow at the CURRENT viewport size.
 * Must run before expandViewportToContent — the assertion is about the
 * layout a visitor actually sees at the device size, not the grown
 * capture viewport.
 *
 * The document check compares the page's scroll width with the viewport,
 * so it cannot see a `position: fixed` element: a dialog or popover never
 * widens the document, however far its content spills. Given a
 * `scopeSelector`, the element it matches is checked as well — it must
 * exist, lie within the viewport, and contain every non-empty descendant
 * horizontally (compared against its own box, so content clipped by
 * design, such as an ellipsis, does not count).
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} [scopeSelector]
 * @returns {Promise<string | null>} a human-readable description of the
 *   overflow (the offending element included), or null when it all fits
 */
async function checkHorizontalOverflow(page, scopeSelector) {
  return page.evaluate(
    ({ tolerance, scope }) => {
      const viewportWidth = window.innerWidth;
      /** @param {Element | null} el */
      const describe = (el) => {
        if (!el) return "no single element found past the viewport edge";
        const id = el.id ? `#${el.id}` : "";
        const classes =
          typeof el.className === "string" && el.className.trim() !== ""
            ? `.${el.className.trim().split(/\s+/).join(".")}`
            : "";
        return `<${el.tagName.toLowerCase()}${id}${classes}>`;
      };

      /** @returns {string | null} */
      const documentOverflow = () => {
        const scrollWidth = document.documentElement.scrollWidth;
        if (scrollWidth <= viewportWidth + tolerance) return null;
        // Name the culprit: the element whose rect reaches furthest past
        // the right edge of the viewport.
        /** @type {Element | null} */
        let widest = null;
        let widestRight = viewportWidth;
        for (const el of document.querySelectorAll("*")) {
          const { right } = el.getBoundingClientRect();
          if (right > widestRight) {
            widestRight = right;
            widest = el;
          }
        }
        return (
          `page is ${scrollWidth}px wide in a ${viewportWidth}px viewport; ` +
          `widest element ${describe(widest)} extends to ` +
          `${Math.round(widestRight)}px`
        );
      };

      /** @param {string} selector @returns {string | null} */
      const scopeOverflow = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return `overflow scope ${selector} matched nothing`;
        const box = el.getBoundingClientRect();
        if (box.left < -tolerance || box.right > viewportWidth + tolerance) {
          return (
            `${selector} spans ${Math.round(box.left)}px to ` +
            `${Math.round(box.right)}px in a ${viewportWidth}px viewport`
          );
        }
        /** @type {Element | null} */
        let worst = null;
        let worstBy = tolerance;
        for (const child of el.querySelectorAll("*")) {
          const rect = child.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const by = Math.max(box.left - rect.left, rect.right - box.right);
          if (by > worstBy) {
            worstBy = by;
            worst = child;
          }
        }
        if (!worst) return null;
        return (
          `${describe(worst)} extends ${Math.round(worstBy)}px outside ` +
          `${selector}`
        );
      };

      const problems = [
        documentOverflow(),
        scope ? scopeOverflow(scope) : null,
      ].filter((problem) => problem !== null);
      return problems.length > 0 ? problems.join("; ") : null;
    },
    { tolerance: OVERFLOW_TOLERANCE, scope: scopeSelector },
  );
}

/**
 * Ceiling on the grown capture height — keeps a runaway page from producing
 * an absurd viewport or PNG, and stays under Chromium's ~16384px screenshot
 * texture limit. A warning is printed when a page is truncated by this cap.
 */
const MAX_CAPTURE_HEIGHT = 12_000;

/**
 * Grows the viewport height until no scroll container overflows, so the
 * subsequent screenshot includes below-fold content that lives inside the
 * app's inner scrolling areas. Runs a few passes because scrollers can nest
 * (admin lists inside the content area); stops early when nothing overflows
 * or when growing stops helping (a fixed-height scroller like a textarea
 * can never be resolved by a taller window).
 *
 * @param {import("@playwright/test").Page} page
 * @param {{ width: number, height: number }} viewport
 * @returns {Promise<{ height: number, hidden: number }>} the final viewport
 *   height and the px of content still hidden when capped (0 when
 *   everything fits)
 */
async function expandViewportToContent(page, viewport) {
  let height = viewport.height;
  let previousOverflow = Infinity;
  for (let pass = 0; pass < 5; pass++) {
    /** Tallest unscrolled remainder among all scroll containers, in px. */
    const overflow = await page.evaluate(() => {
      let max = 0;
      for (const el of document.querySelectorAll("*")) {
        const hidden = el.scrollHeight - el.clientHeight;
        if (hidden <= 1) continue; // <=1px is just rounding, not content
        const { overflowY } = getComputedStyle(el);
        if (overflowY !== "auto" && overflowY !== "scroll") continue;
        max = Math.max(max, hidden);
      }
      return max;
    });
    if (overflow <= 1 || overflow >= previousOverflow) break;
    if (height >= MAX_CAPTURE_HEIGHT) return { height, hidden: overflow };
    previousOverflow = overflow;
    height = Math.min(height + overflow, MAX_CAPTURE_HEIGHT);
    await page.setViewportSize({ width: viewport.width, height });
  }
  return { height, hidden: 0 };
}

/**
 * Max height of a single PNG. Review happens by Claude reading the images,
 * and vision input is downscaled to ~1.15 megapixels — a taller PNG would
 * arrive shrunk past legibility. Pages that grew beyond this are sliced
 * into tiles of this height instead.
 */
const TILE_HEIGHT = 2000;

/** Overlap between consecutive tiles, so a defect can't hide on a cut. */
const TILE_OVERLAP = 100;

/**
 * Captures the current page (already grown to `height` px) as one PNG when
 * it fits in a single tile, or as sequential overlapping tiles otherwise.
 *
 * @param {import("@playwright/test").Page} page
 * @param {{ width: number, height: number }} viewport the base viewport
 * @param {number} height the grown viewport height
 * @param {string} stem output path without the .png / .N.png suffix
 * @returns {Promise<string[]>} the files written
 */
async function captureTiles(page, viewport, height, stem) {
  if (height <= TILE_HEIGHT) {
    const file = `${stem}.png`;
    await page.screenshot({ path: file, fullPage: true });
    return [file];
  }
  /** @type {number[]} */
  const offsets = [];
  for (let y = 0; ; y += TILE_HEIGHT - TILE_OVERLAP) {
    offsets.push(Math.min(y, height - TILE_HEIGHT));
    if (y + TILE_HEIGHT >= height) break;
  }
  /** @type {string[]} */
  const files = [];
  for (const [index, y] of offsets.entries()) {
    const file = `${stem}.${index + 1}.png`;
    await page.screenshot({
      path: file,
      clip: { x: 0, y, width: viewport.width, height: TILE_HEIGHT },
    });
    files.push(file);
  }
  return files;
}

/**
 * Captures one route — as it loads, or in one of its named states — at one
 * viewport: navigate, settle, assert no horizontal overflow at the device
 * size, then write the PNG(s). Failures and overflows are appended to the
 * lists given rather than thrown, so one bad route never stops the run.
 *
 * @param {import("@playwright/test").Page} page
 * @param {Viewport} viewport
 * @param {RouteEntry} entry
 * @param {import("./screenshot-states.mjs").CaptureState | undefined} state
 * @param {CaptureLog} log
 */
async function captureTarget(page, viewport, entry, state, log) {
  const name = state ? stateStem(entry.name, state.state) : entry.name;
  const label =
    `${entry.route}${state ? ` [${state.state}]` : ""} ` +
    `at ${viewport.width}px (${viewport.name})`;
  const stem = path.join(OUTPUT_DIR, `${name}.${viewport.name}`);
  try {
    // Start at the real device size so the page lays out exactly as a
    // visitor first sees it, then (default captures only) grow the
    // viewport for the capture.
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await state?.before?.(page);
    await page.goto(`${baseUrl}${entry.route}`, {
      waitUntil: state?.waitUntil ?? "networkidle",
      timeout: 60_000,
    });
    await waitForImages(page);
    await waitForAnimations(page);
    if (state?.after) {
      await state.after(page);
      await waitForAnimations(page);
    }
    // Assert no horizontal overflow while still at the device size —
    // growing the viewport below changes the layout under test.
    const overflow = await checkHorizontalOverflow(page, state?.overflowScope);
    if (overflow) {
      log.overflows.push(`${label}: ${overflow}`);
      console.error(`  OVERFLOW ${label}: ${overflow}`);
    }
    if (viewport.assertOnly) {
      if (!overflow) console.log(`checked ${label} — no overflow`);
      return;
    }
    if (state) {
      // One viewport-height at the device size: growing the viewport would
      // re-centre a fixed overlay in a window thousands of px tall, and the
      // default capture already covers the full page.
      const file = `${stem}.png`;
      await page.screenshot({ path: file });
      log.states.set(name, state.intent);
      console.log(`captured ${path.relative(process.cwd(), file)}`);
      return;
    }
    const { height, hidden } = await expandViewportToContent(page, viewport);
    // Growing the viewport can reveal images that only start loading
    // once visible, and can retrigger transitions — settle both again.
    await waitForImages(page);
    await waitForAnimations(page);
    const files = await captureTiles(page, viewport, height, stem);
    for (const file of files) {
      console.log(`captured ${path.relative(process.cwd(), file)}`);
    }
    if (hidden > 0) {
      console.warn(
        `  warning: ${entry.route} (${viewport.name}) is taller than ` +
          `the ${MAX_CAPTURE_HEIGHT}px capture cap — the last ` +
          `~${hidden}px of content are not in the screenshots`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.failures.push(`${label}: ${message}`);
  } finally {
    // One page serves every route in a context: a stub left behind would
    // turn the next route's capture into a stubbed one that still passes.
    if (state) await page.unrouteAll({ behavior: "ignoreErrors" });
  }
}

/**
 * @typedef {object} CaptureLog
 * @property {string[]} failures routes that could not be captured
 * @property {string[]} overflows horizontal-overflow findings
 * @property {Map<string, string>} states captured named states' stems and
 *   intents, for named-states.md
 */

/**
 * Captures every route — then each of its named states — at every
 * viewport on the given page, resizing the viewport between routes (one
 * page per context keeps the session — and for admin, the login — intact
 * across viewports).
 *
 * @param {import("@playwright/test").Page} page
 * @param {RouteEntry[]} entries
 * @param {CaptureLog} log
 */
async function captureRoutes(page, entries, log) {
  for (const viewport of VIEWPORTS) {
    for (const entry of entries) {
      await captureTarget(page, viewport, entry, undefined, log);
      for (const state of statesFor(entry)) {
        await captureTarget(page, viewport, entry, state, log);
      }
    }
  }
}

/**
 * Writes named-states.md beside the PNGs: one line per captured state, so
 * CI's reviewer knows what each one shows on purpose (and that a failure
 * in it is intended). Nothing is written when no state was captured.
 *
 * @param {Map<string, string>} states stem -> intent
 */
function writeStateManifest(states) {
  if (states.size === 0) return;
  const lines = [
    "# Named states",
    "",
    "Files named `<page>.<state>.<viewport>.png` show a page in a state",
    "opened on purpose before capture, one viewport-height at the device",
    "size. What each state deliberately shows:",
    "",
    ...[...states].map(([stem, intent]) => `- \`${stem}\` — ${intent}`),
    "",
  ];
  fs.writeFileSync(path.join(OUTPUT_DIR, "named-states.md"), lines.join("\n"));
}

/** Prints the capture plan as JSON (`--list`). */
function printPlan() {
  const plan = {
    viewports: VIEWPORTS.map((viewport) => viewport.name),
    targets: routes.map((entry) => ({
      route: entry.route,
      name: entry.name,
      states: statesFor(entry).map((state) => ({
        state: state.state,
        intent: state.intent,
        stem: stateStem(entry.name, state.state),
      })),
    })),
  };
  console.log(JSON.stringify(plan, null, 2));
}

async function main() {
  // Before the wipe below, so listing the plan never deletes captures.
  if (process.argv.includes("--list")) {
    printPlan();
    return;
  }

  const publicEntries = routes.filter(
    (entry) => !entry.route.startsWith("/admin"),
  );
  const adminEntries = routes.filter((entry) =>
    entry.route.startsWith("/admin"),
  );

  fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const browser = await chromium.launch();
  /** @type {CaptureLog} */
  const log = { failures: [], overflows: [], states: new Map() };
  const { failures, overflows } = log;
  try {
    if (publicEntries.length > 0) {
      const context = await browser.newContext({ reducedMotion: "reduce" });
      const page = await context.newPage();
      await captureRoutes(page, publicEntries, log);
      await context.close();
    }
    if (adminEntries.length > 0) {
      // A separate context so the public pages above are captured exactly
      // as a visitor sees them, never with signed-in admin state. No login
      // step: the bundle these run against signs itself in (#266).
      const context = await browser.newContext({ reducedMotion: "reduce" });
      const page = await context.newPage();
      await captureRoutes(page, adminEntries, log);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  writeStateManifest(log.states);

  if (failures.length > 0) {
    console.error(`\nFailed to capture ${failures.length} screenshot(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
  }
  if (overflows.length > 0) {
    console.error(
      `\nHorizontal overflow on ${overflows.length} route/width ` +
        "combination(s) — the page is wider than the viewport, or a " +
        "named state's overlay spills out of its bounds:",
    );
    for (const overflow of overflows) console.error(`  - ${overflow}`);
  }
  if (failures.length > 0 || overflows.length > 0) process.exit(1);
  console.log(
    `\nAll screenshots written to ${OUTPUT_DIR} (no horizontal overflow)`,
  );
}

await main();
