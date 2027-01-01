// A shared scene's files, on R2 by content hash: what the document only names. A scene with objects from a `.max` file
// shares as a pack, a `.3js` of what those objects draw with (meshes, the geometry under their stacks, images), named in
// `doc.packs`; everyone in the room fetches each pack once. A Bitmap's image goes up by itself, its hash already being
// what the map names. A project folder's maps stay on each person's computer: a pack holds their paths, as a `.3js` does.
import { type SceneDocument } from "@3js-studio/scene";
import { ref } from "vue";

import { assetsInUse, importKeysInUse, loadPack, sceneFile, SurfacesLeftOut } from "../files.ts";
import { addAsset, assetOf } from "../materials/assets.ts";
import { syncMaterials } from "../materials/build.ts";
import { model, viewports } from "../studio.ts";
import { headersFor } from "./link.ts";
import { filesLeft, forgetFile, keepFile } from "./unsent.ts";

const sha256 = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** What the Worker takes: uploads over this are stopped here, with a clear reason. */
const MAX_FILE = 100 * 1024 * 1024;

/** The room whose files these are: they are kept under its id (server/files.ts). */
let room = "";
const fileAt = (hash: string, of = room) => `/api/rooms/${of}/files/${hash}`;
/** Stops the uploads under way when the tab leaves the room they are for. */
let uploads = new AbortController();

/** Files on their way up that this browser couldn't keep: only this tab has them. */
const onlyHere = new Set<string>();
export const filesOnlyHere = ref(false);
/** In this browser until it is up there: a page reloaded meanwhile sends it again (bringLeft). */
async function keep(hash: string, name: string, type: string, bytes: Uint8Array): Promise<void> {
  if (bytes.length > MAX_FILE) return;
  try {
    await keepFile(room, hash, name, type, bytes);
    onlyHere.delete(hash);
  } catch {
    onlyHere.add(hash);
  }
  filesOnlyHere.value = onlyHere.size > 0;
}

/** Uploads under way from this tab, by hash: a second ask for one waits for it, rather than sending it again. */
const uploading = new Map<string, Promise<string>>();

/** Sends bytes up under their hash; resolves with it once R2 holds them. */
async function upload(bytes: Uint8Array, name: string, type: string, already?: Promise<void>): Promise<string> {
  if (!room) throw new Error("the shared scene was left");
  if (bytes.length > MAX_FILE) throw new Error(`${name} is too big to share (${Math.round(bytes.length / 1048576)} MB; at most 100 MB)`);
  const to = fileAt("");
  const of = room;
  const { signal } = uploads;
  const hash = await sha256(bytes);
  const under = uploading.get(hash);
  if (under) return under;
  const kept = already ?? keep(hash, name, type, bytes);
  const going = send(bytes, name, type, of, to + hash, signal)
    .then(() => {
      void kept.then(() => forgetFile(of, hash)).catch(() => {});
      onlyHere.delete(hash);
      filesOnlyHere.value = onlyHere.size > 0;
      return hash;
    })
    .finally(() => uploading.delete(hash));
  uploading.set(hash, going);
  return going;
}

/**
 * One upload: skipped when the room has the file. The room takes files only once it holds the scene, which the sharing
 * tab sends as it joins, so a 404 (no scene there yet) is tried again for a few seconds; a 409 is someone else's upload
 * of the same file under way, waited for.
 */
async function send(bytes: Uint8Array, name: string, type: string, of: string, to: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const who = await headersFor(of);
    const known = await fetch(to, { method: "HEAD", signal, headers: who }).catch(() => null);
    if (known?.ok) return;
    const sent = await fetch(to, { method: "PUT", signal, body: bytes as Uint8Array<ArrayBuffer>, headers: { ...who, "content-type": type, "x-file-name": encodeURIComponent(name) } });
    if (sent.ok) return;
    if ((sent.status === 404 || sent.status === 409) && attempt < 8) {
      await wait(500 * 2 ** Math.min(attempt, 4));
      continue;
    }
    throw new Error(sent.status === 413 ? `${name} is too big to share` : sent.status === 429 || sent.status === 404 ? `${name} didn't upload: ${await sent.text()}` : `${name} didn't upload (${sent.status})`);
  }
}

/** Packs already fetched here, or sent from here. */
const fetched = new Set<string>();
/** The file objects (their import keys) some pack of this room holds, and the images up there. */
const packed = new Set<string>();
const sent = new Set<string>();

/** The room these files are for, "" once it is left; another room starts with nothing up there that it can count on. */
export function useRoom(id: string): void {
  if (id === room) return;
  room = id;
  uploads.abort();
  uploads = new AbortController();
  packed.clear();
  sent.clear();
  brought.clear();
  onlyHere.clear();
  filesOnlyHere.value = false;
}

/** The line to the room went: files on their way, up or down, end now rather than hang on it, and are asked for again once it is back. */
export function cutUploads(): void {
  uploads.abort(new Error("the connection to the shared scene was lost"));
  uploads = new AbortController();
}

/** What was brought back: an image, or a pack with the file objects in it. */
const brought = new Map<string, string[] | null>();
/** What earlier pages were still sending comes back from this browser, for the scene that names it. Answers how many files. */
export async function bringLeft(): Promise<number> {
  const of = room;
  const files = await filesLeft(of).catch(() => []);
  for (const { hash, name, type, bytes } of files)
    try {
      if (type === "application/zip") brought.set(hash, await loadPack(bytes));
      else {
        await addAsset(name, type, bytes);
        brought.set(hash, null);
      }
    } catch {
      // Damaged: what it held shows as missing.
      void forgetFile(of, hash).catch(() => {});
    }
  return files.length;
}
/** What was brought back and has gone up since. One that nothing here names may be another tab's, still sending it. */
export async function forgetLeft(): Promise<void> {
  const of = room;
  for (const [hash, keys] of [...brought])
    if (keys ? keys.every((key) => packed.has(key)) : sent.has(hash)) {
      brought.delete(hash);
      await forgetFile(of, hash);
    }
}

/** What to do when an image of the room before arrives in this one (client.ts). */
let lateImage = (): void => {};
export const onLateImage = (run: () => void): void => void (lateImage = run);

/** Images the scene names that aren't known to be up there yet go up. */
export async function sendNewAssets(): Promise<void> {
  const fresh = [...assetsInUse(model.doc)].flatMap((key) => {
    const asset = !sent.has(key) && assetOf(key);
    return asset ? [{ key, asset }] : [];
  });
  for (const { key } of fresh) sent.add(key);
  // All of them kept before the first goes: with the line down none does, and the page may be reloaded.
  const kept = Promise.all(fresh.map(({ key, asset }) => keep(key, asset.name, asset.type, asset.bytes))).then(() => {});
  await kept;
  // One that doesn't go up doesn't hold back the others; it is said once they have been tried.
  const failed: unknown[] = [];
  for (const { key, asset } of fresh)
    try {
      await upload(asset.bytes, asset.name, asset.type, kept);
    } catch (error) {
      sent.delete(key);
      failed.push(error);
    }
  if (failed.length) throw failed[0];
}

/**
 * What the scene has that the room doesn't yet goes up: images, and a pack of the file objects no pack holds. Answers that pack's
 * hash, if one was needed, and why something didn't: an image that doesn't go up doesn't keep the meshes from going, nor from being kept.
 */
export async function uploadForSharing(): Promise<{ pack: string | null; failed?: unknown }> {
  const [images, pack] = await Promise.allSettled([sendNewAssets(), sendPack()]);
  const no = [pack, images].find((r) => r.status === "rejected");
  const failed = no ? (no.reason ?? new Error("it was stopped")) : pack.status === "fulfilled" ? pack.value.leftOut : undefined;
  return { pack: pack.status === "fulfilled" ? pack.value.hash : null, ...(failed && { failed }) };
}
/** `leftOut`: why an object didn't go in it. No earlier copy of a room's holds the others, so they go without it. */
async function sendPack(): Promise<{ hash: string | null; leftOut?: SurfacesLeftOut }> {
  let fresh = importKeysInUse(model.doc).filter((key) => !packed.has(key));
  if (!fresh.length) return { hash: null };
  let leftOut: SurfacesLeftOut | undefined;
  const pack = await sceneFile({ only: new Set(fresh) }).catch((error: unknown) => {
    if (!(error instanceof SurfacesLeftOut)) throw error;
    leftOut = error;
    fresh = fresh.filter((key) => !error.objects.has(key));
    return fresh.length ? sceneFile({ only: new Set(fresh) }) : null;
  });
  if (!pack) return { hash: null, leftOut };
  const hash = await upload(pack, "scene.3js", "application/zip");
  fetched.add(hash);
  for (const key of fresh) packed.add(key);
  return { hash, leftOut };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const fileName = (header: string | null, fallback: string) => {
  try {
    return decodeURIComponent(header ?? "") || fallback;
  } catch {
    return fallback;
  }
};

/**
 * Fetches an image the document names. The edit that names it reaches the room before its upload ends (a big image takes
 * a while), so it is tried again for about two minutes; one still not there shows as missing.
 */
async function fetchAsset(key: string): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(key)) return;
  // The room it is asked of, even once this tab has left it: the scene is still here, and wants its images.
  const of = room;
  const at = fileAt(key);
  for (let attempt = 0; attempt < 9; attempt++) {
    const got = await fetch(at, { headers: await headersFor(of) }).catch(() => null);
    if (got?.ok) {
      await addAsset(fileName(got.headers.get("x-file-name"), key), got.headers.get("content-type") ?? "application/octet-stream", new Uint8Array(await got.arrayBuffer()));
      if (room === of) sent.add(key);
      // Shared again as a room of its own meanwhile: that one has the image only once this tab sends it.
      else if (room) lateImage();
      syncMaterials(model.doc);
      viewports.value?.requestRender();
      return;
    }
    await wait(500 * 2 ** attempt);
  }
}

/** Brings in what a room's document names and this browser hasn't got. Resolves once its meshes can be drawn; `images`, once those are here too. */
export async function fetchRoomFiles(doc: SceneDocument): Promise<{ images: Promise<unknown> }> {
  const gone: string[] = [];
  const of = room;
  const { signal } = uploads;
  for (const hash of doc.packs ?? []) {
    if (fetched.has(hash)) continue;
    const got = await fetch(fileAt(hash, of), { signal, headers: await headersFor(of) });
    // Gone (its room's files were deleted, or by hand): the others still come, and what it held shows as missing.
    if (got.status === 404) {
      gone.push(hash);
      continue;
    }
    if (!got.ok) throw new Error(`a file of this scene isn't there (${got.status})`);
    for (const key of await loadPack(new Uint8Array(await got.arrayBuffer()))) packed.add(key);
    fetched.add(hash);
  }
  // Images don't hold the scene up: each shows when it comes.
  for (const key of assetsInUse(doc)) if (!assetOf(key) && !asking.has(key)) asking.set(key, fetchAsset(key).finally(() => asking.delete(key)));
  if (gone.length) throw new Error(`${gone.length === 1 ? "one of its files is" : `${gone.length} of its files are`} no longer stored, so what ${gone.length === 1 ? "it holds" : "they hold"} shows as missing`);
  return { images: imagesComing() };
}
const asking = new Map<string, Promise<void>>();
/** Settled once the images on their way are here, or have been given up on. */
export const imagesComing = (): Promise<unknown> => Promise.allSettled(asking.values());
