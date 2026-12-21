import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Plugin } from "vite";

/**
 * Dev-only: answer an app's public-asset URLs from its local `public-r2/` folder.
 *
 * An app's public bucket is bound `remote: true`, so without this a dev server reads the **live**
 * bucket. That makes publishing and previewing the same action: you cannot see new art until you push
 * it, and you cannot push to look at something without changing what visitors are served. Nothing
 * about that is a sync problem — it is simply the wrong bucket to be reading during development.
 *
 * So: anything present in `public-r2/` is answered from disk, and anything absent falls through to
 * the worker exactly as before. That fallback is what keeps this honest — a teammate's asset you
 * haven't rebuilt yet still loads, so a missing local file degrades to the old behaviour instead of
 * a broken image.
 *
 * The inner loop becomes build → refresh, with no network in it at all, and `pnpm r2:push` goes back
 * to meaning "publish".
 *
 * Set `BOA_LOCAL_ASSETS=off` to disable and read the live bucket — which is how you check what
 * visitors are actually being served before deploying.
 *
 * It lives here because `public-r2/` is this package's folder, and because it did not for a while:
 * two apps each carried a copy, and one of them had already lost the `addDir` fix
 * below by the time a third app needed it.
 *
 * ## Serving was only half of it
 *
 * Answering the URL is useless if nothing ever requests it. An app that decides whether an asset
 * EXISTS from a committed record of the bucket (a committed `r2-versions.json`, say) never asks for a file
 * that has not been pushed once, so a brand-new frame showed as a placeholder rather than a broken
 * image. So the plugin also exports the keys it can serve, as the virtual module
 * `virtual:local-public-assets`, which such an app merges into its key set under
 * `import.meta.env.DEV`. In a production build the module resolves to an empty list, so nothing
 * about the local folder can reach a visitor.
 */

/** Virtual module: the R2 keys present in the local stage. Empty in a production build. */
const VIRTUAL = "virtual:local-public-assets";
const RESOLVED = `\0${VIRTUAL}`;

export type LocalPublicAssetsOptions = {
  /**
   * The URL prefix the app's worker serves public keys under, with slashes: `/api/public/` or
   * `/public-assets/`, say. A request's path after it is the key.
   */
  route: string;
  /** The stage folder, relative to the dev server's cwd. */
  dir?: string;
};

/**
 * Every file under `public-r2/`, as R2 keys (forward slashes, relative to the folder).
 *
 * `withFileTypes` rather than a `statSync` per entry: the stage holds thousands of files and one
 * `readdir` per folder answers both questions at once.
 */
function localKeys(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else out.push(`${prefix}${e.name}`);
    }
  };
  walk(root, "");
  return out;
}

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  gif: "image/gif",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
  json: "application/json",
  glb: "model/gltf-binary",
  ply: "application/octet-stream",
};

const contentTypeFor = (key: string): string =>
  TYPES[key.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

export function localPublicAssets(opts: LocalPublicAssetsOptions): Plugin {
  const dirName = opts.dir ?? "public-r2";
  const route = opts.route.endsWith("/") ? opts.route : `${opts.route}/`;
  const root = resolve(process.cwd(), dirName);
  const enabled = process.env["BOA_LOCAL_ASSETS"] !== "off";
  /** True only while the dev server is up — a build must never see the local folder's contents. */
  let serving = false;

  return {
    name: "local-public-assets",
    // NOT `apply: 'serve'`: a serve-only plugin is dropped from the build entirely, and then the
    // virtual module below would fail to resolve there. It stays registered and returns an empty
    // list instead, so a build never learns what is on this machine's disk.
    // Ahead of the Cloudflare plugin's handler, which would otherwise take the request to the worker
    // and out to the remote bucket.
    enforce: "pre",

    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      // Read at load time rather than at plugin construction, so a build in another terminal is
      // picked up by a refresh — the module is invalidated below when a file changes.
      const keys = serving ? localKeys(root) : [];
      return `export default ${JSON.stringify(keys)}`;
    },

    configureServer(server) {
      if (!enabled) {
        server.config.logger.info(`[local-public-assets] off — ${route}* reads the live bucket`);
        return;
      }
      serving = true;
      if (!existsSync(root)) {
        server.config.logger.warn(
          `[local-public-assets] no ${dirName}/ yet — ${route}* falls through to the live bucket.`,
        );
      }

      server.middlewares.use(route, (req, res, next) => {
        const raw = (req.url ?? "/").split("?")[0] ?? "/";
        let key: string;
        try {
          key = decodeURIComponent(raw.replace(/^\//, ""));
        } catch {
          return next();
        }
        // The middleware is mounted at the route, so `req.url` is already relative to it. Traversal
        // is still checked: this reads from disk with the dev server's own permissions.
        if (!key || key.includes("..") || key.includes("\0")) return next();

        const file = resolve(root, key);
        if (!file.startsWith(root + sep)) return next();
        if (!existsSync(file)) return next();
        const stat = statSync(file);
        if (!stat.isFile()) return next();

        /**
         * **Never immutable in dev, whatever the URL says.**
         *
         * Apps append `?v=<hash>` and production answers those with a one-year immutable cache —
         * correct there, because a changed file gets a new hash and therefore a new URL. Locally the
         * file changes the moment a build runs, while the hash may not. Honouring immutable here
         * would cache the old bytes under an unchanged URL and quietly show you yesterday's art,
         * which is the exact failure this plugin exists to remove. Revalidate every time instead; it
         * is one cheap 304 against local disk.
         */
        const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
        if (req.headers["if-none-match"] === etag) {
          res.statusCode = 304;
          res.setHeader("etag", etag);
          res.setHeader("cache-control", "no-cache");
          return res.end();
        }

        res.setHeader("etag", etag);
        res.setHeader("cache-control", "no-cache");
        res.setHeader("content-type", contentTypeFor(key));
        res.setHeader("accept-ranges", "bytes");

        // Safari — iOS especially — opens media with `Range: bytes=0-` and wants a 206 back before it
        // will start playing. Production answers ranges, so dev has to as well or narration and
        // ambience behave differently in the one place you actually listen to them.
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers["range"] ?? ""));
        if (range) {
          const startRaw = range[1];
          const endRaw = range[2];
          const start = startRaw ? Number(startRaw) : 0;
          const end = endRaw ? Math.min(Number(endRaw), stat.size - 1) : stat.size - 1;
          if (!Number.isFinite(start) || start > end || start >= stat.size) {
            res.statusCode = 416;
            res.setHeader("content-range", `bytes */${stat.size}`);
            return res.end();
          }
          res.statusCode = 206;
          res.setHeader("content-range", `bytes ${start}-${end}/${stat.size}`);
          res.setHeader("content-length", String(end - start + 1));
          return createReadStream(file, { start, end }).pipe(res);
        }

        res.statusCode = 200;
        res.setHeader("content-length", String(stat.size));
        return createReadStream(file).pipe(res);
      });

      // A build runs in another terminal and adds files this module has already listed. Watching the
      // folder and invalidating on a NEW key turns "restart the dev server" back into "refresh the
      // page" — which is the whole promise of this plugin, and the part a cached module list would
      // quietly break for exactly the art you just made.
      server.watcher.add(root);
      let known = new Set(localKeys(root));
      /**
       * Once per burst, not once per file. A build writes its files one after another, and every event
       * re-listed the whole stage and reloaded every open tab: 2,747 voice clips were 2,747 reloads
       * , and the dev pages hung until the server was restarted. A short trailing
       * wait makes a build one re-list and one reload, and a single file still shows within a blink.
       */
      let pending: ReturnType<typeof setTimeout> | undefined;
      const recheck = () => {
        clearTimeout(pending);
        pending = setTimeout(recheckNow, 300);
      };
      const recheckNow = () => {
        const now = localKeys(root);
        if (now.length === known.size && now.every((k) => known.has(k))) return;
        known = new Set(now);
        const mod = server.moduleGraph.getModuleById(RESOLVED);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
        server.config.logger.info(`[local-public-assets] ${now.length} local keys — reloading`);
      };
      /**
       * `addDir` TOO, and that is not belt-and-braces.
       *
       * A build writing the first file into a brand-new folder arrives as `addDir` followed by `add`
       * for a path under a directory the watcher has never seen, and the `add` is the one that can go
       * missing. A stale key list has no symptom except silence — the file is on disk, the middleware
       * would serve it, and nothing ever asks for it — so it is worth one extra `readdir`.
       *
       * A 2s poll closes the race outright, and was tried and taken out: re-listing the stage forty
       * times a minute is a standing cost for a fault the directory event already covers.
       */
      for (const event of ["add", "unlink", "addDir", "unlinkDir"] as const) server.watcher.on(event, recheck);

      server.config.logger.info(
        `[local-public-assets] serving ${route}* from ${dirName}/ · ${known.size} local keys (BOA_LOCAL_ASSETS=off to disable)`,
      );
    },
  };
}
