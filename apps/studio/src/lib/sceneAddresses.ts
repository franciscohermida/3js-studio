// What a scene names by address (a .glb's images, a MaterialX map's file, a camera's background) is fetched by whoever looks at the
// scene, and signed in to an account service on this site (account.ts) their browser would send its cookie along: a scene made for it
// could sign them out, or call whatever else the service answers to a GET. So these never carry the cookie, and of this site they reach
// only what the studio serves for scenes.
import type { LoadingManager } from "three";

/** An address an agent's tool is given: without the cookie. */
export const fetchWithoutCookie = (address: string): Promise<Response> => fetch(address, { credentials: "omit" });

/** What the studio serves for scenes, on the site and by its local server. */
const FOR_SCENES = /^\/(?:api\/public|cases|@fs|@hosts|@project|@volumes)\//;
/** An address a scene names: nowhere on this site but there, by a redirect from there either. */
export async function fetchForScene(address: string): Promise<Response> {
  const own = ofThisSite(address);
  if (own && !FOR_SCENES.test(new URL(address, location.href).pathname)) throw new Error("a scene names nothing else on this site");
  return fetch(address, { credentials: "omit", redirect: own ? "error" : "follow" });
}

/** A file inside a folder, as the end of an address. A `..` would lead out of it, to any address of the site: refused. */
export function pathInside(file: string): string {
  const parts = file.split("/");
  if (parts.some((part) => /^\.{1,2}$/.test(part))) throw new Error(`${file} isn't a path inside its folder`);
  return parts.map(encodeURIComponent).join("/");
}

/** An address of this site. What a file holds inside it (`blob:`, `data:`) isn't one. */
export function ofThisSite(address: string, page: string = location.href): boolean {
  try {
    const { protocol, host } = new URL(address, page);
    return /^https?:$/.test(protocol) && host === new URL(page).host;
  } catch {
    return false;
  }
}

/**
 * A three.js loader's manager, for a scene's files: nothing of this site is asked for, as three's loaders send the cookie there. The
 * image shows as missing. An opened file has no folder on the site, so a path in it led nowhere before either.
 */
export function onlyElsewhere<T extends LoadingManager>(manager: T): T {
  manager.setURLModifier((address) => (ofThisSite(address) ? "data:," : address));
  return manager;
}
