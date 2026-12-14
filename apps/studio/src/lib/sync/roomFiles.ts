// A shared scene's files, on R2 by content hash: what the document only names. A scene with objects from a `.max` file
// shares as a pack, a `.3js` of what those objects draw with (meshes, the geometry under their stacks, images), named in
// `doc.packs`; everyone in the room fetches each pack once. A Bitmap's image goes up by itself, its hash already being
// what the map names. A project folder's maps stay on each person's computer: a pack holds their paths, as a `.3js` does.
import { type SceneDocument } from "@3js-studio/scene";

import { assetsInUse, importKeysInUse, loadPack, sceneFile } from "../files.ts";
import { addAsset, assetOf } from "../materials/assets.ts";
import { syncMaterials } from "../materials/build.ts";
import { model, viewports } from "../studio.ts";

const sha256 = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** What the Worker takes: uploads over this are stopped here, with a clear reason. */
const MAX_FILE = 100 * 1024 * 1024;

/**
 * Files expire 30 days after they were stored (server/index.ts), so a room open longer, or opened again, can name one
 * that is gone. Whoever finds one gone asks the room (studio:missing), and whoever here has it sends it again (resend):
 * an image as itself, under the same hash; a pack as a new pack of what it held, which replaces it in the document.
 */
let askRoom: (hashes: string[]) => void = () => {};
export function onMissing(ask: (hashes: string[]) => void): void {
  askRoom = ask;
}

/** The room whose files these are: they are kept under its id (server/files.ts). */
let room = "";
const fileAt = (hash: string) => `/api/rooms/${room}/files/${hash}`;

/** Sends bytes up under their hash; true once R2 holds them. */
async function upload(bytes: Uint8Array, name: string, type: string): Promise<string> {
  if (bytes.length > MAX_FILE) throw new Error(`${name} is too big to share (${Math.round(bytes.length / 1048576)} MB; at most 100 MB)`);
  const hash = await sha256(bytes);
  const known = await fetch(fileAt(hash), { method: "HEAD" }).catch(() => null);
  if (known?.ok) return hash;
  const sent = await fetch(fileAt(hash), { method: "PUT", body: bytes as Uint8Array<ArrayBuffer>, headers: { "content-type": type, "x-file-name": encodeURIComponent(name) } });
  if (!sent.ok) throw new Error(sent.status === 413 ? `${name} is too big to share` : sent.status === 429 ? `${name} didn't upload: ${await sent.text()}` : `${name} didn't upload (${sent.status})`);
  return hash;
}

/** Packs already fetched here, or sent from here. */
const fetched = new Set<string>();
/** The file objects (their import keys) some pack of this room holds, and the images up there. */
const packed = new Set<string>();
const sent = new Set<string>();

/** The room these files are for; another room starts with nothing up there that it can count on. */
export function useRoom(id: string): void {
  if (id === room) return;
  room = id;
  packed.clear();
  sent.clear();
}

/** Images the scene names that aren't known to be up there yet go up. */
export async function sendNewAssets(): Promise<void> {
  for (const key of assetsInUse(model.doc)) {
    const asset = assetOf(key);
    if (!asset || sent.has(key)) continue;
    sent.add(key);
    try {
      await upload(asset.bytes, asset.name, asset.type);
    } catch (error) {
      sent.delete(key);
      throw error;
    }
  }
}

/** What the scene has that the room doesn't yet: images, and a pack of the file objects no pack holds. Returns that pack's hash, if one was needed. */
export async function uploadForSharing(): Promise<string | null> {
  await sendNewAssets();
  const fresh = importKeysInUse(model.doc).filter((key) => !packed.has(key));
  if (!fresh.length) return null;
  const hash = await upload(await sceneFile({ only: new Set(fresh) }), "scene.3js", "application/zip");
  fetched.add(hash);
  for (const key of fresh) packed.add(key);
  return hash;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const fileName = (header: string | null, fallback: string) => {
  try {
    return decodeURIComponent(header ?? "") || fallback;
  } catch {
    return fallback;
  }
};

/** Fetches an image the document names. A peer's upload may still be on its way: it is tried again for a while. */
async function fetchAsset(key: string): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(key)) return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const got = await fetch(fileAt(key)).catch(() => null);
    // Still gone after a moment: expired, or never sent. Whoever has it sends it again, under the same hash.
    if (got?.status === 404 && attempt === 2) askRoom([key]);
    if (got?.ok) {
      await addAsset(fileName(got.headers.get("x-file-name"), key), got.headers.get("content-type") ?? "application/octet-stream", new Uint8Array(await got.arrayBuffer()));
      sent.add(key);
      syncMaterials(model.doc);
      viewports.value?.requestRender();
      return;
    }
    await wait(500 * 2 ** attempt);
  }
}

/** Brings in what a room's document names and this browser hasn't got. Resolves once its meshes can be drawn. */
export async function fetchRoomFiles(doc: SceneDocument): Promise<void> {
  const gone: string[] = [];
  for (const hash of doc.packs ?? []) {
    if (fetched.has(hash)) continue;
    const got = await fetch(fileAt(hash));
    // Expired: the others' packs still come, and whoever here has what it held packs it again (its new pack comes as
    // a write).
    if (got.status === 404) {
      gone.push(hash);
      continue;
    }
    if (!got.ok) throw new Error(`a file of this scene isn't there (${got.status})`);
    for (const key of await loadPack(new Uint8Array(await got.arrayBuffer()))) packed.add(key);
    fetched.add(hash);
  }
  // Images don't hold the scene up: each shows when it comes.
  for (const key of assetsInUse(doc)) if (!assetOf(key) && !asking.has(key)) {
    asking.add(key);
    void fetchAsset(key).finally(() => asking.delete(key));
  }
  if (gone.length) {
    askRoom(gone);
    throw new Error("part of this scene has expired; the others in the room are asked to send it again");
  }
}
const asking = new Set<string>();

/**
 * Sends again what the room found gone, of what this tab has: images under their own hash; a pack this tab loaded or
 * made, as a new pack of the objects in use, after a moment's wait (another tab may answer first, and the document
 * then names its pack instead). Returns each pack replaced and its replacement, for the document.
 */
export async function resend(hashes: string[]): Promise<{ old: string; next: string }[]> {
  const replaced: { old: string; next: string }[] = [];
  for (const hash of hashes) {
    const asset = assetOf(hash);
    if (asset) {
      await upload(asset.bytes, asset.name, asset.type);
      continue;
    }
    if (!fetched.has(hash) || !model.doc.packs?.includes(hash)) continue;
    await wait(Math.random() * 2000);
    if (!model.doc.packs?.includes(hash)) continue;
    const keys = importKeysInUse(model.doc);
    if (!keys.length) continue;
    const next = await upload(await sceneFile({ only: new Set(keys) }), "scene.3js", "application/zip");
    fetched.add(next);
    for (const key of keys) packed.add(key);
    if (next !== hash) replaced.push({ old: hash, next });
  }
  return replaced;
}
