import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginOption, ViteDevServer } from "vite";
import { devPortFile } from "../../vite-dev-port-file";
import publicConfig from "../../apps/public/vite.config";
import adminConfig from "../../apps/admin/vite.config";

// scripts/dev.sh prints its `stack ready:` line only once both vite dev
// servers have written the port they actually bound to a file in
// $KARI_DEV_PORT_DIR (issue #474). Neither config pins its port with
// `strictPort`, so this file is the only place dev.sh can learn a bumped
// port from without parsing vite's coloured log output.

/** A stand-in for the http server vite hands to configureServer. */
class FakeHttpServer extends EventEmitter {
  addr: ReturnType<import("node:net").Server["address"]> = null;
  address() {
    return this.addr;
  }
  /** Bind (as far as the plugin can tell) and fire `listening`. */
  listen(addr: FakeHttpServer["addr"]) {
    this.addr = addr;
    this.emit("listening");
  }
}

function fakeServer(httpServer: FakeHttpServer | null) {
  const warn = vi.fn();
  const server = { httpServer, config: { logger: { warn } } };
  return { server: server as unknown as ViteDevServer, warn };
}

/** Drives the plugin's configureServer hook the way vite would. */
function configure(name: string, server: ViteDevServer) {
  const { configureServer } = devPortFile(name);
  if (typeof configureServer !== "function") {
    throw new Error("devPortFile must expose a configureServer function");
  }
  configureServer.call(
    // The hook uses none of vite's plugin context.
    {} as ThisParameterType<typeof configureServer>,
    server,
  );
}

const tcp = (port: number) => ({ address: "::1", family: "IPv6", port });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dev-port-file-"));
  vi.stubEnv("KARI_DEV_PORT_DIR", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const portFile = (name: string) => join(dir, `${name}.port`);

describe("devPortFile", () => {
  it("only applies to the dev server", () => {
    expect(devPortFile("public").apply).toBe("serve");
  });

  it("writes the bound port once the server is listening", () => {
    const http = new FakeHttpServer();
    configure("public", fakeServer(http).server);
    expect(existsSync(portFile("public"))).toBe(false);
    http.listen(tcp(5175));
    expect(readFileSync(portFile("public"), "utf8")).toBe("5175\n");
  });

  it("names the file after the app, so two servers do not collide", () => {
    const pub = new FakeHttpServer();
    const admin = new FakeHttpServer();
    configure("public", fakeServer(pub).server);
    configure("admin", fakeServer(admin).server);
    pub.listen(tcp(5173));
    admin.listen(tcp(5174));
    expect(readFileSync(portFile("public"), "utf8")).toBe("5173\n");
    expect(readFileSync(portFile("admin"), "utf8")).toBe("5174\n");
  });

  it("rewrites the file when a restarted server listens again", () => {
    const http = new FakeHttpServer();
    configure("admin", fakeServer(http).server);
    http.listen(tcp(5174));
    http.listen(tcp(5176));
    expect(readFileSync(portFile("admin"), "utf8")).toBe("5176\n");
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
  ])("does nothing when KARI_DEV_PORT_DIR is %s", (_label, value) => {
    vi.stubEnv("KARI_DEV_PORT_DIR", value);
    const http = new FakeHttpServer();
    configure("public", fakeServer(http).server);
    expect(http.listenerCount("listening")).toBe(0);
    http.listen(tcp(5173));
    expect(existsSync(portFile("public"))).toBe(false);
  });

  it("does nothing in middleware mode, where there is no http server", () => {
    expect(() => configure("public", fakeServer(null).server)).not.toThrow();
  });

  it.each([
    ["a pipe path", "/tmp/vite.sock"],
    ["null", null],
  ])("writes no file when address() is %s", (_label, addr) => {
    const http = new FakeHttpServer();
    configure("public", fakeServer(http).server);
    http.listen(addr);
    expect(existsSync(portFile("public"))).toBe(false);
  });

  it("warns rather than throwing when the file cannot be written", () => {
    vi.stubEnv("KARI_DEV_PORT_DIR", join(dir, "missing"));
    const http = new FakeHttpServer();
    const { server, warn } = fakeServer(http);
    configure("public", server);
    expect(() => http.listen(tcp(5173))).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain("public.port");
  });
});

// Without this, deleting the plugin from a config leaves every test above
// green while dev.sh's ready line silently never prints.
describe("the vite configs", () => {
  const names = (plugins: PluginOption[] | undefined): string[] =>
    (plugins ?? [])
      .flat(Infinity as 1)
      .flatMap((p) =>
        p && typeof p === "object" && "name" in p ? [p.name] : [],
      );

  it.each([
    ["public", publicConfig],
    ["admin", adminConfig],
  ])("the %s app reports its dev port", (_label, config) => {
    expect(names(config.plugins)).toContain("dev-port-file");
  });
});
