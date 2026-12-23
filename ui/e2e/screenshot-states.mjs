// Named capture states for e2e/screenshots.mjs (#424): UI that only exists
// after an interaction (a dialog opened, a popover shown) or while the
// network misbehaves (a load that failed, a load still in flight), which a
// capture of the page as it loads can never show.
//
// Each state belongs to one default route entry (by its `name`) and is
// captured from a fresh navigation after that route's own capture, at the
// real device size only — never grown or tiled — as
// <page>.<state>.<viewport>.png. Two optional hooks put the page in the
// state: `before` runs BEFORE navigation (route stubs: answer a request
// with a 502, or never answer it), `after` runs once the page has loaded
// (clicks). Every stub is removed after the state's capture, whatever
// happened, so none can leak into the next route.
//
// Rules for an entry — read them before adding one:
//   - Keep the list short. Each state adds three PNGs to a CI review billed
//     to the maintainer's subscription; it is a visual-check surface, not
//     an e2e suite. A one-off look belongs in a throwaway probe instead
//     (docs/visual-checks.md).
//   - A hook may OPEN destructive UI but must never answer it, and must
//     leave nothing saved: every route and viewport shares one seeded
//     stack, so a "Yes" here breaks every later capture.
//   - Hold a route rather than throttle the network: a request that is
//     never answered gives the in-flight state deterministically. Such a
//     state needs `waitUntil: "load"`, since `networkidle` never comes.
//   - Route handlers must be stateless: the dev bundle runs effects twice
//     (StrictMode), so a stubbed request can arrive more than once.
//   - Give overlays an `overflowScope`. The document-width check cannot see
//     a `position: fixed` element; a state without a scope is covered for
//     page-level overflow only.
//   - `intent` is one sentence for CI's reviewer (written to
//     named-states.md beside the PNGs): what the capture deliberately
//     shows, so an intended failure is not reported as a broken page.

/**
 * @typedef {import("@playwright/test").Page} Page
 * @typedef {import("@playwright/test").Route} Route
 */

/**
 * @typedef {object} CaptureState
 * @property {string} page the `name` of the default route entry it opens
 * @property {string} state kebab-case, unique within its page
 * @property {string} intent one sentence: what the capture shows on purpose
 * @property {(page: Page) => Promise<void>} [before] runs before navigation
 * @property {(page: Page) => Promise<void>} [after] runs after load
 * @property {"networkidle" | "load"} [waitUntil] defaults to networkidle
 * @property {string} [overflowScope] selector of the element (typically a
 *   fixed overlay) whose own bounds and contents are checked too
 */

/**
 * The API's haiku list request (`GET <api>/haiku`), as a URL predicate
 * rather than a glob: the API's origin and port differ per stack, and `?`
 * is a glob wildcard (the same reasoning as `isUpload` in
 * e2e/admin-journeys.spec.ts).
 *
 * @param {URL} url
 */
const isHaikuList = (url) => url.pathname === "/haiku";

/**
 * Applies `handle` to the haiku list request only. `/haiku` is also the
 * public site's page path, so documents are always let through.
 *
 * @param {(route: Route) => Promise<void> | void} handle
 * @returns {(page: Page) => Promise<void>}
 */
const stubHaikuList = (handle) => async (page) => {
  await page.route(isHaikuList, (route) =>
    route.request().resourceType() === "document"
      ? route.fallback()
      : handle(route),
  );
};

const LINK_BUBBLE = '[role="group"][aria-label="link actions"]';

/** @type {CaptureState[]} */
export const CAPTURE_STATES = [
  {
    page: "admin-haiku-list",
    state: "delete-dialog",
    intent:
      "the delete confirmation for the first haiku, opened and left " +
      "unanswered",
    after: async (page) => {
      await page
        .getByRole("button", { name: "Delete", exact: true })
        .first()
        .click();
      // Stop here: answering would delete the seeded haiku every later
      // capture relies on.
      await page.locator(".admin-confirmation").waitFor();
    },
    overflowScope: ".admin-confirmation",
  },
  {
    page: "admin-haiku-list",
    state: "load-error",
    intent:
      "deliberate: the haiku list request is stubbed to fail (502), so " +
      "the page shows its load-error card",
    before: stubHaikuList((route) =>
      route.fulfill({ status: 502, body: "Bad Gateway" }),
    ),
    after: async (page) => {
      await page.locator(".admin-load-error").waitFor();
    },
    overflowScope: ".admin-load-error",
  },
  {
    page: "admin-haiku-list",
    state: "loading",
    intent:
      "deliberate: the haiku list request is held open, so the page " +
      "shows its loading overlay",
    // Never answered: the overlay stays up for as long as the capture
    // needs. The next navigation discards the request.
    before: stubHaikuList(() => {}),
    waitUntil: "load",
    after: async (page) => {
      await page.locator(".admin-loading").waitFor();
    },
    overflowScope: ".admin-loading > div",
  },
  {
    page: "admin-other-works-editor",
    state: "link-bubble",
    intent:
      "the link actions bubble, opened by clicking the seeded link in " +
      "the post body",
    after: async (page) => {
      // `openOnClick` is off, so the click puts the cursor in the link.
      await page.locator(".tiptap-container .ProseMirror a").first().click();
      await page.locator(LINK_BUBBLE).waitFor();
      // floating-ui places the bubble asynchronously: wait until it hangs
      // below its link, not merely until it is visible. The first line box,
      // not the bounding box: a wrapped link's box spans both lines, and
      // the bubble sits under the line the cursor is on.
      await page.waitForFunction((selector) => {
        const link = document.querySelector(".tiptap-container .ProseMirror a");
        const bubble = document.querySelector(selector);
        const line = link?.getClientRects()[0];
        if (!line || !bubble) return false;
        return bubble.getBoundingClientRect().top >= line.bottom;
      }, LINK_BUBBLE);
    },
    overflowScope: LINK_BUBBLE,
  },
];

/**
 * The one place a state's filename stem is built; the capture and the
 * reviewer's manifest both use it.
 *
 * @param {string} pageName
 * @param {string} stateName
 */
export function stateStem(pageName, stateName) {
  return `${pageName}.${stateName}`;
}

/**
 * Throws, naming the entry, if any state is malformed — so a bad entry
 * fails before a browser starts.
 *
 * @param {CaptureState[]} states
 * @param {string[]} pageNames the default route entries' names
 * @param {string[]} viewportNames
 */
export function validateStates(states, pageNames, viewportNames) {
  const seen = new Set();
  for (const entry of states) {
    const stem = stateStem(entry.page, entry.state);
    const label = `capture state ${stem}`;
    if (!/^[a-z][a-z0-9-]*$/.test(entry.state)) {
      throw new Error(`${label}: state name must be kebab-case`);
    }
    if (viewportNames.includes(entry.state)) {
      throw new Error(`${label}: state name is a viewport name`);
    }
    if (!pageNames.includes(entry.page)) {
      throw new Error(`${label}: no default route is named ${entry.page}`);
    }
    if (pageNames.includes(stem)) {
      throw new Error(`${label}: collides with a default route name`);
    }
    if (seen.has(stem)) throw new Error(`${label}: listed twice`);
    seen.add(stem);
    if (entry.intent.trim() === "") {
      throw new Error(`${label}: intent is empty`);
    }
    if (!entry.before && !entry.after) {
      throw new Error(`${label}: has neither a before nor an after hook`);
    }
  }
}
