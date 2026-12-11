// Unit tests must never reach the real API or S3 (#360). Every service in
// packages/shared fetches from VITE_API_URL / VITE_S3_URL, which
// vitest.config.ts points at `*.test.local` hosts that do not resolve, so a
// test that forgets to stub a service makes a real DNS lookup per call. The
// page components that call those services catch the rejection and fall
// back, so the test still passes: slow, environment-dependent and silent.
//
// The guard replaces the global `fetch` with a wrapper that refuses any
// request to a configured host, records it, and rejects without touching the
// network. Rejecting alone is not enough -- the caller swallows it -- so
// setup.ts also calls `assertNoGuardedFetches()` after every test, which
// throws and fails the test that made the call. Anything else (the loopback
// servers some tests start themselves) passes through to the real fetch.
//
// It coexists with the usual stubs: `vi.stubGlobal("fetch", ...)` and
// `vi.spyOn(globalThis, "fetch")` replace or wrap the guard for one test and
// `vi.unstubAllGlobals()` / `vi.restoreAllMocks()` put it back. The guard is
// a plain function, not a `vi.fn`, so setup.ts's `vi.resetAllMocks()` never
// strips it.
import { expect } from "vitest";

/** The env vars naming the hosts no unit test may really fetch from. */
const GUARDED_ENV_VARS = ["VITE_API_URL", "VITE_S3_URL"] as const;

type Env = Partial<Record<string, string | undefined>>;

/**
 * The hosts (with port, if any) the configured env vars point at. Read from
 * the env rather than hard-coded, so vitest.config.ts stays the one place
 * they are named -- and a test that `vi.stubEnv`s one is guarded under the
 * host it actually uses.
 */
export function guardedHosts(env: Env): Set<string> {
  const hosts = new Set<string>();
  for (const name of GUARDED_ENV_VARS) {
    const value = env[name];
    if (!value) continue;
    try {
      hosts.add(new URL(value).host);
    } catch {
      // Not an absolute URL: nothing a fetch could resolve to a host.
    }
  }
  return hosts;
}

/** The absolute URL a `fetch` input names, or undefined if it has none. */
function requestUrl(input: RequestInfo | URL): URL | undefined {
  const raw =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : String(input);
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

export interface FetchGuardOptions {
  /** The fetch to hand every unguarded request to. */
  realFetch: typeof fetch;
  /** The env to read the guarded hosts from, at call time. */
  env: () => Env;
  /** Labels a violation with where it happened (the test file and name). */
  describeCaller: () => string;
}

export interface FetchGuard {
  fetch: typeof fetch;
  /** Returns the violations recorded so far and forgets them. */
  takeViolations: () => string[];
}

export function createFetchGuard({
  realFetch,
  env,
  describeCaller,
}: FetchGuardOptions): FetchGuard {
  let violations: string[] = [];

  const guarded = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url && guardedHosts(env()).has(url.host)) {
      violations.push(`${url.href} (from ${describeCaller()})`);
      return Promise.reject(
        new TypeError(
          `fetch blocked by the unit-test fetch guard: ${url.href}. ` +
            "Stub the service or fetch (see docs/testing.md).",
        ),
      );
    }
    return realFetch(input, init);
  };

  return {
    fetch: guarded as typeof fetch,
    takeViolations: () => {
      const taken = violations;
      violations = [];
      return taken;
    },
  };
}

/** Builds the error a test fails with for the given violations. */
export function violationError(violations: string[]): Error {
  return new Error(
    `This test made ${violations.length} real fetch(es) to a configured ` +
      "API/S3 host. Unit tests must stub the service (vi.mock) or the " +
      "global fetch (mockFetchOnce / vi.stubGlobal) -- see the network " +
      "section of docs/testing.md. Blocked:\n  " +
      violations.join("\n  "),
  );
}

function describeCurrentTest(): string {
  const { testPath, currentTestName } = expect.getState();
  return `${testPath ?? "unknown file"} > ${currentTestName ?? "outside a test"}`;
}

let installed: FetchGuard | undefined;

/** Installs the guard as the global `fetch`. Idempotent. */
export function installFetchGuard(): void {
  if (installed) return;
  installed = createFetchGuard({
    realFetch: globalThis.fetch.bind(globalThis),
    env: () => import.meta.env,
    describeCaller: describeCurrentTest,
  });
  globalThis.fetch = installed.fetch;
}

/**
 * Throws (failing the current test or hook) if any guarded fetch happened
 * since the last check. Called from setup.ts's afterEach and afterAll.
 */
export function assertNoGuardedFetches(): void {
  const violations = installed?.takeViolations() ?? [];
  if (violations.length > 0) throw violationError(violations);
}

/**
 * Returns and forgets the installed guard's pending violations, for the
 * guard's own tests to assert on a violation without failing.
 */
export function takeGuardedFetches(): string[] {
  return installed?.takeViolations() ?? [];
}
