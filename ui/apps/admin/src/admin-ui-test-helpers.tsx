import { expect, Mock, onTestFinished, vi } from "vitest";
import { Profiler, useContext } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryRouter,
  DataRouter,
  RouterProvider,
  To,
} from "react-router";
import { AdminUi, AdminUiContext, Confirm } from "./admin-ui-context";
import {
  AssistantContext,
  AssistantContextValue,
  AssistantSubject,
} from "./assistant/assistant-context";
import { AssistantProvider } from "./assistant/assistant-provider";

/** AdminUi with every function mocked, for asserting page behavior. */
export interface AdminUiMock extends AdminUi {
  showLoading: Mock<(message: string, progress?: number) => void>;
  hideLoading: Mock<() => void>;
  confirm: Mock<Confirm>;
  notify: Mock<(message: string, type?: "success" | "error") => void>;
}

export function mockAdminUi(): AdminUiMock {
  return {
    isLoading: false,
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    confirm: vi.fn(),
    notify: vi.fn(),
  };
}

/**
 * Renders ui inside a mocked AdminUiContext and returns the mocks. Like
 * renderAdminPage, a render loop fails the test instead of hanging it.
 */
export function renderWithAdminUi(
  ui: React.ReactElement,
  adminUi: AdminUiMock = mockAdminUi(),
) {
  const loopGuard = renderLoopGuard();
  const utils = loopGuard.render(() =>
    render(
      <AdminUiContext.Provider value={adminUi}>
        <Profiler id="admin-ui" onRender={loopGuard.onCommit}>
          {ui}
        </Profiler>
      </AdminUiContext.Provider>,
    ),
  );
  return { ...utils, adminUi };
}

/**
 * Renders an admin page the way the admin shell mounts it: on a data
 * router (required by useBlocker) at its /admin/<section>/:id? route,
 * inside a mocked AdminUiContext and the assistant provider the shell wraps
 * `<Routes>` in. Returns the router for URL assertions and history
 * navigation (router.navigate(-1) is the browser back button), and
 * `subject` — what the page has told the helper is on her screen.
 */
export function renderAdminPage(
  ui: React.ReactElement,
  path: string,
  initialEntry: string = path.replace("/:id?", ""),
  adminUi: AdminUiMock = mockAdminUi(),
) {
  // Mutated by the probe below on every render, so a test reads what the
  // page is publishing NOW rather than what it published when it mounted.
  const subject: { current: AssistantSubject } = { current: {} };
  function AssistantSubjectProbe() {
    // The provider below is mounted right here, so the context is never
    // null — asserted rather than branched on, because a fallback no test
    // can reach would be an untestable branch against the coverage ratchet.
    const context = useContext(AssistantContext) as AssistantContextValue;
    subject.current = context.subject;
    return null;
  }
  const loopGuard = renderLoopGuard();
  const router = createMemoryRouter(
    [
      {
        path,
        element: (
          <AdminUiContext.Provider value={adminUi}>
            <AssistantProvider>
              <Profiler id="admin-page" onRender={loopGuard.onCommit}>
                {ui}
              </Profiler>
              <AssistantSubjectProbe />
            </AssistantProvider>
          </AdminUiContext.Provider>
        ),
      },
    ],
    { initialEntries: [initialEntry] },
  );
  const utils = loopGuard.render(() =>
    render(<RouterProvider router={router} />),
  );
  return { ...utils, adminUi, router, subject };
}

/**
 * Commits a page may make without the event loop turning before the
 * guard calls it a render loop. Real renders settle in a handful; React's
 * own nested-update limit is 50.
 */
const RENDER_LOOP_LIMIT = 200;

// Captured at import, before any test can install fake timers: the guard's
// reset must fire whenever the real event loop turns, not when a test
// advances its fake clock.
const realSetTimeout = globalThis.setTimeout;

/**
 * Turns a page's render loop (an effect that sets fresh state on every
 * render) into a named test failure instead of a hang (#1175).
 *
 * Such a loop runs synchronously inside `render()`/`act()`, so it starves
 * the event loop: vitest's test timeout can never fire, and React 19 only
 * console.errors "Maximum update depth exceeded" for passive-effect loops
 * — which page tests mock away. So the guard counts the page's commits
 * and resets the count whenever a macrotask gets to run; a loop never lets
 * one run. Past the limit it throws from the Profiler callback, which
 * React routes to the nearest error boundary — the router's, under
 * renderAdminPage — unmounting the page and ending the loop. With no
 * boundary (renderWithAdminUi) React unmounts the whole root and the
 * throw surfaces straight out of `render()`/`act()`. Otherwise the error
 * is rethrown where the test will see it: straight after the initial
 * render, or when the test finishes.
 */
function renderLoopGuard() {
  let commits = 0;
  let resetPending = false;
  let error: Error | null = null;
  let reported = false;
  // Throws the loop error once, so a loop caught after the initial render
  // is not reported a second time when the test finishes.
  const check = () => {
    if (!error || reported) return;
    reported = true;
    throw error;
  };
  onTestFinished(check);
  return {
    /**
     * Runs the initial render, then reports a loop it caught. A loop error
     * that `render()` itself threw (no error boundary) is marked reported,
     * so the test sees it once, not again when it finishes.
     */
    render<T>(renderTree: () => T): T {
      let result: T;
      try {
        result = renderTree();
      } catch (thrown) {
        reported = thrown === error;
        throw thrown;
      }
      check();
      return result;
    },
    onCommit() {
      if (!resetPending) {
        resetPending = true;
        realSetTimeout(() => {
          commits = 0;
          resetPending = false;
        });
      }
      commits += 1;
      if (commits > RENDER_LOOP_LIMIT && !error) {
        error = new Error(
          `Render loop: the page committed ${commits} times without ` +
            "yielding to the event loop. Look for an effect that sets " +
            "state to a fresh value ({}, [], new Map()) on every render, " +
            "or a hook dependency whose identity changes every render.",
        );
        throw error;
      }
    },
  };
}

/**
 * Navigates the test router, the way a real in-app navigation would.
 *
 * The empty `act` first is a microtask yield that lets already-scheduled
 * React work settle; it is NOT a guarantee that a render the test just
 * triggered has committed. (An earlier version of this comment claimed
 * React flushes pending passive effects before the next discrete event —
 * it does not, #835.) A test that navigates after async work, such as a
 * save, must first await a post-commit signal of the state it depends on
 * — usually `waitUntilClean`.
 */
export async function navigateInTest(router: DataRouter, to: To | number) {
  await act(async () => {});
  await act(async () => {
    // The two arms look identical on purpose: `navigate` is overloaded
    // (a path, or a history delta -- navigate(-1) is the back button) and
    // TypeScript will not resolve an overload against the `To | number`
    // union, so the call has to be made once per narrowed type.
    await (typeof to === "number" ? router.navigate(to) : router.navigate(to));
  });
}

/**
 * Waits until the page has committed its clean (saved) state, for a test
 * that saves and then leaves.
 *
 * A success toast is NOT that signal: `notify("... saved")` is called in
 * the same continuation as the setState that makes the page clean, so it
 * fires before that render has even started. The assistant subject is:
 * every page publishes `{ dirty }` from a passive effect declared right
 * after its `useUnsavedChanges(dirty)` call, and a component's passive
 * effects run in hook order, so once the subject says clean, the clean
 * render has committed and the guard's effects have flushed too. That
 * hook order is load-bearing — keep `useUnsavedChanges` first in a page.
 *
 * Asserts on `dirty` alone: other subject fields (a haiku's title) change
 * with the edit itself.
 */
export async function waitUntilClean(subject: { current: AssistantSubject }) {
  await waitFor(() => expect(subject.current.dirty).toBe(false));
}

/**
 * Runs the onYes callback of the most recent confirm() call, exactly as
 * the provider's Yes button would.
 */
export async function answerYes(adminUi: AdminUiMock) {
  const call = adminUi.confirm.mock.calls.at(-1);
  if (!call) throw new Error("confirm() was never called");
  await act(async () => {
    call[1]();
  });
}

/**
 * Runs the onNo callback of the most recent confirm() call, exactly as
 * the provider's No button would. (Callers that pass no onNo are simply
 * not run — same as the provider.)
 */
export async function answerNo(adminUi: AdminUiMock) {
  const call = adminUi.confirm.mock.calls.at(-1);
  if (!call) throw new Error("confirm() was never called");
  await act(async () => {
    call[2]?.();
  });
}

/**
 * Checks that a list page makes no claim about the section being empty
 * while its list is unknown (#1278): through the first load, and again
 * through a Retry after that load failed — the flaky connection the
 * claim is likeliest on. The empty state must still arrive once an empty
 * list has. `holdLoad` installs the given pending promise as the page's
 * list fetch; it is called once per load.
 */
export async function expectNoEmptyClaimWhileLoading(
  ui: React.ReactElement,
  path: string,
  holdLoad: (load: Promise<never[]>) => void,
  emptyCopy: string,
) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const holdNextLoad = () => {
    let settle!: { resolve: (list: never[]) => void; reject: () => void };
    holdLoad(
      new Promise((resolve, reject) => {
        settle = { resolve, reject: () => reject(new Error("GET failed")) };
      }),
    );
    return settle;
  };
  // The list page is up (its Add button is there) but its data is not.
  const expectNoClaim = () => {
    expect(screen.getByRole("button", { name: /^Add / })).toBeTruthy();
    expect(screen.queryByText(emptyCopy)).toBeNull();
  };

  const firstLoad = holdNextLoad();
  renderAdminPage(ui, path);
  expectNoClaim();

  await act(async () => firstLoad.reject());
  const retry = holdNextLoad();
  await act(async () => screen.getByRole("button", { name: "Retry" }).click());
  expectNoClaim();

  await act(async () => retry.resolve([]));
  expect(screen.getByText(emptyCopy)).toBeTruthy();
}

/**
 * Checks that a deep link to one item (`/haiku/h1`) survives a failed list
 * load, so a successful Retry opens the item she asked for rather than
 * dropping her on the list (#1296). A failed load is not a verdict that
 * the id is stale: the list is not known yet. `failNextLoad` makes the
 * page's next list fetch reject; the fetch after it (the Retry's) must
 * resolve with a list containing the linked item.
 */
export async function expectDeepLinkSurvivesFailedLoad(
  ui: React.ReactElement,
  path: string,
  deepLink: string,
  failNextLoad: () => void,
) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  failNextLoad();
  const { router } = renderAdminPage(ui, path, deepLink);

  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(router.state.location.pathname).toBe(deepLink);

  await act(async () => retry.click());
  expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy();
  expect(router.state.location.pathname).toBe(deepLink);
}
