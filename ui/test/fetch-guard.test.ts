// Tests for the unit-test fetch guard (#360). This file runs in the `unit`
// project, so setup.ts has installed the guard exactly as every app test
// sees it.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createFetchGuard,
  guardedHosts,
  takeGuardedFetches,
  violationError,
} from "./fetch-guard";
import { SiteSettingsService } from "@kari/shared/services/site-settings";

const API = import.meta.env.VITE_API_URL;
const S3 = import.meta.env.VITE_S3_URL;

describe("guardedHosts", () => {
  it("names the hosts of the configured API and S3 URLs", () => {
    expect(guardedHosts(import.meta.env)).toEqual(
      new Set([new URL(API).host, new URL(S3).host]),
    );
  });

  it("keeps a port and skips unset or relative values", () => {
    expect(
      guardedHosts({
        VITE_API_URL: "http://api.example:8080/v1",
        VITE_S3_URL: "/s3",
      }),
    ).toEqual(new Set(["api.example:8080"]));
    expect(guardedHosts({})).toEqual(new Set());
  });
});

describe("createFetchGuard", () => {
  const env = { VITE_API_URL: "https://api.x", VITE_S3_URL: "https://s3.x" };

  function makeGuard() {
    const realFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const guard = createFetchGuard({
      realFetch,
      env: () => env,
      describeCaller: () => "a.test.ts > a test",
    });
    return { realFetch, guard };
  }

  it.each([
    ["a string", "https://api.x/haiku"],
    ["a URL", new URL("https://s3.x/site-settings.json")],
    ["a Request", new Request("https://api.x/blog", { method: "POST" })],
  ])("blocks %s naming a configured host", async (_, input) => {
    const { realFetch, guard } = makeGuard();
    await expect(guard.fetch(input)).rejects.toThrow(/fetch guard/);
    expect(realFetch).not.toHaveBeenCalled();
    expect(guard.takeViolations()).toEqual([
      `${new URL(input instanceof Request ? input.url : input).href}` +
        " (from a.test.ts > a test)",
    ]);
    // Taking them forgets them.
    expect(guard.takeViolations()).toEqual([]);
  });

  it.each([
    "http://localhost:4173/admin/",
    "http://127.0.0.1:5173/",
    "https://api.x.evil/",
    "not a url",
  ])("passes %s through to the real fetch", async (input) => {
    const { realFetch, guard } = makeGuard();
    const init = { method: "GET" };
    await guard.fetch(input, init);
    expect(realFetch).toHaveBeenCalledWith(input, init);
    expect(guard.takeViolations()).toEqual([]);
  });
});

describe("violationError", () => {
  it("names every blocked call and points at the docs", () => {
    const error = violationError(["https://api.x/a (from f > t)"]);
    expect(error.message).toContain("https://api.x/a (from f > t)");
    expect(error.message).toContain("docs/testing.md");
  });
});

describe("the installed guard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("records a call whose rejection the caller swallowed", async () => {
    // getFromS3 rejects; page code catches it and falls back, which is
    // exactly the silent case the guard exists for.
    await SiteSettingsService.getFromS3().catch(() => undefined);
    const violations = takeGuardedFetches();
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(
      /^https:\/\/s3\.test\.local\/site-settings\.json \(from .*fetch-guard\.test\.ts > the installed guard > records/,
    );
  });

  // The proof the guard fails the TEST, not just the fetch: setup.ts's
  // afterEach throws for the swallowed call, and `it.fails` passes only
  // because that failure happened.
  it.fails(
    "fails a test whose swallowed fetch reached a guarded host",
    async () => {
      await fetch(`${API}/haiku`).catch(() => undefined);
    },
  );

  it("stays out of the way of a stubbed fetch", async () => {
    const stub = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", stub);
    await fetch(`${API}/haiku`);
    expect(stub).toHaveBeenCalledOnce();
    expect(takeGuardedFetches()).toEqual([]);
  });

  it("is back in place after the stub is removed", async () => {
    await expect(fetch(`${S3}/x.json`)).rejects.toThrow(/fetch guard/);
    expect(takeGuardedFetches()).toHaveLength(1);
  });
});
