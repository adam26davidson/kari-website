import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Tells scripts/dev.sh which port this dev server actually bound to.
 *
 * Neither app pins its port with `strictPort` -- parallel worktree stacks
 * rely on vite's "5174 is taken, using 5175" bump -- so the real port is
 * known only to vite, and its own `Local:` line is ANSI-coloured even when
 * written to a file. dev.sh exports KARI_DEV_PORT_DIR (a private temp dir)
 * and prints its `stack ready:` line once both apps have written
 * `<name>.port` there (issue #474). The file appearing is also the proof
 * that the server is listening.
 *
 * With KARI_DEV_PORT_DIR unset (a plain `npm run dev`) this does nothing.
 * It never throws: failing to report a port must not take the dev server
 * down with it.
 *
 * @param name the file stem dev.sh reads: "public" or "admin"
 */
export function devPortFile(name: string): Plugin {
  return {
    name: "dev-port-file",
    apply: "serve",
    configureServer(server) {
      const dir = process.env.KARI_DEV_PORT_DIR;
      const http = server.httpServer;
      if (!dir || !http) return;
      const file = join(dir, `${name}.port`);
      // `on`, not `once`: a restart (a config edit) listens again, possibly
      // on a different port, and the file should say where it is now.
      http.on("listening", () => {
        const address = http.address();
        if (!address || typeof address === "string") return;
        try {
          writeFileSync(file, `${address.port}\n`);
        } catch (error) {
          server.config.logger.warn(
            `dev-port-file: could not write ${file}: ${String(error)}`,
          );
        }
      });
    },
  };
}
