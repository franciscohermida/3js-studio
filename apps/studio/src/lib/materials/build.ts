// The studio's materials: @3js-studio/materials (the catalogue, the maps as nodes, materials made from records), given
// the studio's images: a Bitmap's asset (decoded here when the browser can't read it) or, for one from a .max file, its
// path in the project folder.
import { type MaterialImages, useMaterialImages } from "@3js-studio/materials";
import { decodeImage, NEEDS_DECODER } from "../images.ts";
import { folderImage } from "../projectFolder.ts";
import { ref, watch } from "vue";
import { assetOf, assetVersion } from "./assets.ts";

/** An image by a path under the open asset's host folder, or null (no asset open, an absolute path, not there). */
async function hostImage(path: string): Promise<HTMLImageElement | null> {
  if (/^([a-z]:|\/|\\)/i.test(path)) return null;
  const [{ openAsset }, { hosts }] = await Promise.all([import("../assets.ts"), import("virtual:studio-hosts")]);
  const host = hosts.find((h) => h.name === openAsset.value?.host);
  if (!host) return null;
  const got = await fetch(`/@fs/${host.root.replace(/\/$/, "")}/${path}`);
  if (!got.ok || !(got.headers.get("content-type") ?? "").startsWith("image/")) return null;
  const url = URL.createObjectURL(await got.blob());
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/**
 * The host asset open now, which a bitmap's `path` is read under: part of each bitmap's key, so one made in a new scene
 * (no host yet, so nothing to read) is read again once the scene is a host's asset. It stayed unread for good before,
 * even after saving it as the host's asset and opening it again.
 */
const openHost = ref("");
/** Bumped when the open host changes, so the materials are made again and their bitmaps' keys read anew. */
const hostChanges = ref(0);
void import("../assets.ts").then(({ openAsset }) =>
  watch(
    () => openAsset.value?.host ?? "",
    (host) => {
      openHost.value = host;
      hostChanges.value++;
    },
    { immediate: true },
  ),
);

const studioImages: MaterialImages = {
  // Whether the image is here yet counts: in a shared scene it may arrive after the map does.
  keyOf: (map) => `${!!assetOf(String(map.params.asset ?? ""))}|${map.params.path ? openHost.value : ""}`,
  mimeOf: (map) => assetOf(String(map.params.asset ?? ""))?.type,
  version: () => assetVersion.value + hostChanges.value * 1e6,
  load(map, ready, failed) {
    const asset = assetOf(String(map.params.asset ?? ""));
    if (asset && NEEDS_DECODER.test(asset.name)) {
      // What a browser can't read by itself.
      void decodeImage(asset.name, asset.bytes.slice().buffer as ArrayBuffer).then((found) => (found ? ready(found) : failed(asset.name)));
    } else if (asset) {
      const image = new Image();
      const url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.type }));
      image.onload = () => {
        URL.revokeObjectURL(url);
        ready(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        failed(asset.name);
      };
      image.src = url;
    } else if (typeof map.params.path === "string" && map.params.path) {
      // A map names its image by path: under the open asset's host folder (a host's scene file carries no images:
      // painted textures), else the project folder (a .max file's maps).
      const path = map.params.path;
      void hostImage(path).then((found) => found ?? folderImage(path)).then((found) => found && ready(found));
    }
  },
};
useMaterialImages(studioImages);

export { attributesRead, materialFor, materialState, needsNodes, onTextureFailed, onTextureReady, renderTwinOf, surfaceOf, syncMaterials } from "@3js-studio/materials";
