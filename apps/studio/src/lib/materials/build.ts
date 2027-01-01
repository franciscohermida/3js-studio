// The studio's materials: @3js-studio/materials (the catalogue, the maps as nodes, materials made from records), given
// the studio's images: a Bitmap's asset (decoded here when the browser can't read it) or, for one from a .max file, its
// path in the project folder.
import { materialXFiles, type MaterialImages, useMaterialImages } from "@3js-studio/materials";
import { decodeImage, NEEDS_DECODER } from "../images.ts";
import { diskBlob, diskKey, diskScene } from "../project/disk.ts";
import { folderImage, folderRead } from "../projectFolder.ts";
import { onlyElsewhere } from "../sceneAddresses.ts";
import { ref, watch } from "vue";
import { assetOf } from "./assets.ts";

/** An image from its file's bytes; null where they aren't one. */
const imageOf = (blob: Blob): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });

/** An image by its path from the scene open from the disk, or from the open asset's host folder; null (neither open, not there). */
async function hostImage(path: string): Promise<HTMLImageElement | Awaited<ReturnType<typeof decodeImage>>> {
  if (diskScene.value) {
    const file = await diskBlob(path);
    return file && (NEEDS_DECODER.test(file.name) ? decodeImage(file.name, await file.arrayBuffer()) : imageOf(file));
  }
  if (/^([a-z]:|\/|\\)/i.test(path)) return null;
  const [{ openAsset }, { hosts }] = await Promise.all([import("../assets.ts"), import("virtual:studio-hosts")]);
  const host = hosts.find((h) => h.name === openAsset.value?.host);
  if (!host) return null;
  const got = await fetch(`/@fs/${host.root.replace(/\/$/, "")}/${path}`);
  if (!got.ok || !(got.headers.get("content-type") ?? "").startsWith("image/")) return null;
  return imageOf(await got.blob());
}

/**
 * The host asset open now, which a bitmap's `path` is read under: part of each bitmap's key, so one made in a new scene
 * (no host yet, so nothing to read) is read again once the scene is a host's asset. It stayed unread for good before,
 * even after saving it as the host's asset and opening it again. A project folder just read counts the same (studio.ts brings
 * the materials up to date as either changes).
 */
export const openHost = ref("");
void import("../assets.ts").then(({ openAsset }) =>
  watch(
    () => openAsset.value?.host ?? "",
    (host) => void (openHost.value = host),
    { immediate: true },
  ),
);

/**
 * Images decoded and waiting to go to the GPU, let through a few a frame, those largest on screen first: three uploads a map
 * the frame it is first drawn with its image, and a heavy scene's maps all at once held that frame for most of a second (0.7 s
 * for a 65 MB scene). Until its image is let through, a map shows its placeholder (@3js-studio/materials `Placeholder`).
 */
interface Waiting {
  map: { id?: string };
  image: { width?: number; height?: number };
  give: () => void;
}
const waiting: Waiting[] = [];
/** Pixels let through a frame: about one large map (4096 × 1024) at the upload rate measured. */
const PIXELS_A_FRAME = 4_500_000;
let pumping = false;
let scores: { at: number; byMap: Map<string, number> } | null = null;

/** Each waiting map's size on screen: the largest radius, in pixels, of any object whose material reaches it, in the active view. */
async function screenSizes(): Promise<Map<string, number>> {
  if (scores && performance.now() - scores.at < 250) return scores.byMap;
  const [{ model, sceneView, viewports }, THREE, { wiredId }] = await Promise.all([import("../studio.ts"), import("three"), import("@3js-studio/scene")]);
  const doc = model.doc;
  const reach = new Map<string, Set<string>>();
  const mapsUnder = (wires: Record<string, unknown> | undefined, into: Set<string>) => {
    for (const w of Object.values(wires ?? {})) {
      const id = typeof w === "string" || (w && typeof w === "object") ? wiredId(w as never).id : "";
      if (!id || into.has(id)) continue;
      into.add(id);
      mapsUnder(doc.maps?.[id]?.maps as Record<string, unknown> | undefined, into);
    }
  };
  for (const m of Object.values(doc.materials ?? {})) {
    const set = new Set<string>();
    mapsUnder(m.maps as Record<string, unknown>, set);
    reach.set(m.id, set);
  }
  const view = viewports.value?.activeView;
  const camera = view?.camera as (import("three").PerspectiveCamera & import("three").OrthographicCamera) | undefined;
  const height = viewports.value?.renderer.domElement.height ?? 1000;
  const byMap = new Map<string, number>();
  const box = new THREE.Box3();
  const sphere = new THREE.Sphere();
  const toCamera = new THREE.Vector3();
  for (const node of Object.values(doc.nodes)) {
    const maps = node.material ? reach.get(node.material) : undefined;
    if (!maps?.size || !camera) continue;
    const group = sceneView.groupOf(node.id);
    if (!group) continue;
    box.setFromObject(group).getBoundingSphere(sphere);
    let radius = 0;
    if (camera.isPerspectiveCamera) {
      const d = toCamera.copy(sphere.center).applyMatrix4(camera.matrixWorldInverse).z;
      radius = d < 0 ? (sphere.radius / (-d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) * (height / 2) : sphere.radius > toCamera.length() ? height : 0;
    } else radius = (sphere.radius / ((camera.top - camera.bottom) / camera.zoom)) * height;
    for (const id of maps) byMap.set(id, Math.max(byMap.get(id) ?? 0, radius));
  }
  scores = { at: performance.now(), byMap };
  return byMap;
}

async function pump() {
  pumping = false;
  if (!waiting.length) return;
  // A hidden tab draws no frames, so no frame is held by the uploads: everything goes at once (let through a frame at a time,
  // a scene opened in a background tab never had its maps, and an export from it waited for them each frame).
  const all = document.visibilityState === "hidden";
  const sizes = all ? new Map<string, number>() : await screenSizes().catch(() => new Map<string, number>());
  waiting.sort((a, b) => (sizes.get(b.map.id ?? "") ?? 0) - (sizes.get(a.map.id ?? "") ?? 0));
  let pixels = 0;
  while (waiting.length) {
    const next = waiting[0]!;
    const size = (next.image.width ?? 0) * (next.image.height ?? 0);
    if (!all && pixels && pixels + size > PIXELS_A_FRAME) break;
    waiting.shift();
    pixels += size;
    next.give();
  }
  if (waiting.length) pumpLater();
}

/** The next frame's turn, or a moment's where frames don't come (a hidden tab). */
function pumpLater() {
  if (pumping) return;
  pumping = true;
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    void pump();
  };
  const frame = requestAnimationFrame(go);
  const timer = setTimeout(go, 100);
}

/** An image decoded off the page's thread (so the upload copies, never decodes), then let through when its turn comes. */
function whenItsTurn(map: Waiting["map"], image: Waiting["image"], give: () => void) {
  waiting.push({ map, image, give });
  pumpLater();
}

/**
 * The image decoded (`decode()`, so the upload copies, never decodes), or only loaded where decoding waits: a hidden tab puts
 * `decode()` off until it is shown, and a scene opened in a background tab never had its maps, nor did its exports.
 */
function decoded(image: HTMLImageElement): Promise<void> {
  const loadedHidden = new Promise<void>((resolve) => {
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      document.removeEventListener("visibilitychange", hidden);
      resolve();
    };
    // A failure is decode()'s to say.
    const loaded = () => {
      hidden();
      document.addEventListener("visibilitychange", hidden);
    };
    if (image.complete && image.naturalWidth) loaded();
    else image.addEventListener("load", loaded, { once: true });
  });
  return Promise.race([image.decode(), loadedHidden]);
}

const studioImages: MaterialImages = {
  // Whether the image is here yet counts: in a shared scene it may arrive after the map does.
  keyOf: (map) => `${!!assetOf(String(map.params.asset ?? ""))}|${map.params.path ? `${openHost.value}|${folderRead.value}|${diskKey()}` : ""}`,
  mimeOf: (map) => assetOf(String(map.params.asset ?? ""))?.type,
  load(map, ready, failed, absent) {
    const asset = assetOf(String(map.params.asset ?? ""));
    if (asset && NEEDS_DECODER.test(asset.name)) {
      // What a browser can't read by itself.
      void decodeImage(asset.name, asset.bytes.slice().buffer as ArrayBuffer).then((found) => (found ? whenItsTurn(map, found as Waiting["image"], () => ready(found)) : failed(asset.name)));
    } else if (asset) {
      const image = new Image();
      const url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.type }));
      image.src = url;
      void decoded(image).then(
        () => {
          URL.revokeObjectURL(url);
          whenItsTurn(map, image, () => ready(image));
        },
        () => {
          URL.revokeObjectURL(url);
          failed(asset.name);
        },
      );
    } else if (typeof map.params.path === "string" && map.params.path) {
      // A map names its image by path: under the open asset's host folder (a host's scene file carries no images:
      // painted textures), else the project folder (a .max file's maps).
      const path = map.params.path;
      void hostImage(path)
        .then((found) => found ?? folderImage(path))
        .then((found) => (found ? whenItsTurn(map, found as Waiting["image"], () => ready(found)) : absent()), absent);
    } else absent();
  },
};
useMaterialImages(studioImages);
onlyElsewhere(materialXFiles);

export { attributesRead, materialFor, materialState, missingImage, missingImages, missingImagesOf, needsNodes, onMissingImages, onTextureFailed, onTextureReady, renderTwinOf, surfaceOf, syncMaterials } from "@3js-studio/materials";
