// The scenes this browser shared, with the secret that proves it, so a service that keeps shared scenes can offer them once
// someone signs in (docs/embedding.md, "A service that keeps shared scenes"). A page of such a service on the same origin
// reads it, so its key and form are a contract, with its version in `v`; only the studio writes it. Nothing here lends a tab
// to agents: that secret is the tab's own (client.ts, sessionStorage), as a second tab holding it would send its Stop or
// Resume to the room's agents.

export const SHARED_SCENES = "3js-studio:shared-scenes";
/** The most it holds, the newest kept: about 10 KB. */
export const MAX_SHARED = 50;
const MAX_NAME = 100;

export interface SharedScene {
  room: string;
  secret: string;
  /** In ms since 1970. */
  sharedAt: number;
  /** The name of the scene's file, without its extension, when it had one. */
  name?: string;
}

/** The list, newest first; null when a later version of the studio wrote it, which is left as it is. */
function read(): SharedScene[] | null {
  let kept: { v?: unknown; scenes?: unknown } | null;
  try {
    kept = JSON.parse(localStorage.getItem(SHARED_SCENES) ?? "null") as typeof kept;
  } catch {
    return [];
  }
  if (typeof kept?.v === "number" && kept.v > 1) return null;
  return Array.isArray(kept?.scenes) ? (kept.scenes as SharedScene[]).filter((s) => typeof s?.room === "string" && typeof s.secret === "string" && typeof s.sharedAt === "number") : [];
}

function write(scenes: SharedScene[]): void {
  try {
    if (scenes.length) localStorage.setItem(SHARED_SCENES, JSON.stringify({ v: 1, scenes: scenes.slice(0, MAX_SHARED) }));
    else localStorage.removeItem(SHARED_SCENES);
  } catch {
    // No storage, or a full one: the scene is shared all the same, and can be kept from the tab that shared it.
  }
}

/** A room holds the scene this browser gave it. */
export function rememberShared(room: string, secret: string, name = ""): void {
  const scenes = read();
  if (scenes) write([{ room, secret, sharedAt: Date.now(), ...(name && { name: name.slice(0, MAX_NAME) }) }, ...scenes.filter((s) => s.room !== room)]);
}

/** What this browser remembers of a scene it shared. */
export const sharedHere = (room: string): SharedScene | undefined => read()?.find((s) => s.room === room);

/** A room said its scene expired or was deleted. */
export function forgetShared(room: string): void {
  const scenes = read();
  if (scenes?.some((s) => s.room === room)) write(scenes.filter((s) => s.room !== room));
}
