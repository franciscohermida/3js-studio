// A shared scene's link, and what this browser can bring to its room besides (server/door.ts): the secret it kept when it shared the scene, or
// a pass, which the account service on this site gives to a person signed in who may open it. Asked for before anything of the editor is loaded
// (main.ts), so nothing of the studio's is imported here.
import { call, said } from "../accountCall.ts";
import { type ClientMessage, LINK_HEADER, type RoomLook } from "./protocol.ts";
import { sharedHere } from "./sharedScenes.ts";

/** A room, and the word after it in a link that took the place of the scene's first one. */
export interface SceneLink {
  room: string;
  word?: string;
}
export function linkAt(path: string): SceneLink | null {
  const [, room, word] = /^\/s\/([A-Za-z0-9_-]{6,64})(?:\/([A-Za-z0-9]{1,64}))?\/?$/.exec(path) ?? [];
  return room ? { room, ...(word && { word }) } : null;
}
export const pathOf = ({ room, word }: SceneLink): string => `/s/${room}${word ? `/${word}` : ""}`;

/** The word of the link this page has for its room: its address's, or a newer one the room said. */
let known = typeof location === "undefined" ? null : linkAt(location.pathname);
export const wordOf = (room: string): string | undefined => (known?.room === room ? known.word : undefined);
export const knowLink = (link: SceneLink): void => void (known = link);

/** The secret a tab keeps for a room it shared (sessionStorage, so a reload keeps it). */
export const ownerKey = (room: string): string => `3js-studio:owner:${room}`;
/** The secret that proves this browser shared a room's scene; null when it didn't. */
export function secretHere(room: string): string | null {
  try {
    return sessionStorage.getItem(ownerKey(room)) ?? sharedHere(room)?.secret ?? null;
  } catch {
    return null;
  }
}
/** The room this tab is still sharing: it has no scene but the tab's until it says so (client.ts). */
export const SHARING = "3js-studio:sharing";
export function stillSharing(room: string): boolean {
  try {
    return sessionStorage.getItem(SHARING) === room;
  } catch {
    return false;
  }
}

/** The pass had for a room, in this page alone: another page asks for its own. */
let pass: { room: string; key: string; until: number } | null = null;
/** One is asked for anew this long before it ends. */
const SOON_MS = 30_000;
/** Rooms this page had a pass for: whoever it is for may well be given another. */
const hadPass = new Set<string>();
export const everPassed = (room: string): boolean => hadPass.has(room);
/** The service is given this long, less than a room waits to hear what somebody brings (server/SceneRoom.ts). */
const PASS_MS = 8000;
/**
 * A pass from the account service for whoever is signed in; null where it says they have none, or there is no such service. Undefined when it
 * couldn't be asked: that is no refusal, and the pass this page has still does while it lasts.
 */
export async function askPass(room: string): Promise<string | null | undefined> {
  if (!__ACCOUNT_SERVICE__) return null;
  const answer = await call(`/scenes/${room}/pass`, { method: "POST", signal: AbortSignal.timeout(PASS_MS) }).catch(() => null);
  const body = answer?.ok ? ((await said(answer)) as { pass?: unknown; until?: unknown } | null) : null;
  if (typeof body?.pass === "string" && typeof body.until === "number") {
    pass = { room, key: body.pass, until: body.until };
    hadPass.add(room);
    return pass.key;
  }
  if (!answer || answer.ok || answer.status === 429 || answer.status >= 500) return pass?.room === room && pass.until > Date.now() ? pass.key : undefined;
  pass = null;
  return null;
}
/** What this page brings to a room besides its link: the pass it was given, a new one as that ends, or the sharer's secret. */
export async function keyFor(room: string): Promise<string | undefined> {
  const passed = pass?.room !== room ? null : pass.until - Date.now() > SOON_MS ? pass.key : await askPass(room);
  return passed ?? secretHere(room) ?? undefined;
}
export async function entering(room: string): Promise<ClientMessage> {
  const [key, link] = [await keyFor(room), wordOf(room)];
  return { type: "studio:enter", ...(key && { key }), ...(link && { link }) };
}
/** The same, for what is asked of a room by a request. Never in an address, which is logged. */
export async function headersFor(room: string): Promise<Record<string, string>> {
  const [key, link] = [await keyFor(room), wordOf(room)];
  return { ...(key && { authorization: `Bearer ${key}` }), ...(link && { [LINK_HEADER]: link }) };
}

/**
 * What a room says of itself to who brings what this page has; null when it couldn't be asked. Many people behind one address may be asking at
 * once (a class, an office), and be told to wait: `turns`, how many times it is then asked again.
 */
export async function lookAt(room: string, turns = 0): Promise<RoomLook | null> {
  for (;;) {
    const answer = await fetch(`/api/rooms/${room}`, { headers: await headersFor(room), cache: "no-store", signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (answer?.status !== 429 || turns-- <= 0) return answer?.ok ? ((await answer.json().catch(() => null)) as RoomLook | null) : null;
    await new Promise((r) => setTimeout(r, 6000 + Math.random() * 6000));
  }
}
/** The most this page may do: by its link and what it has, else by a pass. Null when the room couldn't be asked. */
export async function mostAt(room: string, turns = 0): Promise<RoomLook | null> {
  const look = await lookAt(room, turns);
  if (look?.state !== "open" || look.access === "edit" || !(await askPass(room))) return look;
  return (await lookAt(room)) ?? look;
}
