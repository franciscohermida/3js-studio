// What a shared scene's document only names, for a page that shows the scene (show.ts): the packs its objects from files draw with, and its images,
// each fetched from its room once, as whoever this page is to it (sync/link.ts).
import { type ImportedGltf } from "../lib/importGltf.ts";
import { type MaterialImages } from "@3js-studio/materials";
import * as THREE from "three";
import { strFromU8, unzipSync } from "three/addons/libs/fflate.module.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { baseIn, type FileBase, wholeDrawing } from "../lib/fileDrawings.ts";
import { decodeImage, NEEDS_DECODER } from "../lib/images.ts";
import { addAsset, assetOf } from "../lib/materials/assets.ts";
import { onlyElsewhere } from "../lib/sceneAddresses.ts";
import { headersFor } from "../lib/sync/link.ts";

/** An object read from a file, by its import key (`source#index`). */
export interface FileObject {
  parts: THREE.Object3D[];
  base: FileBase | null;
}

export class RoomFiles {
  readonly objects = new Map<string, FileObject>();
  readonly #packs = new Map<string, Promise<void>>();
  readonly #images = new Map<string, Promise<boolean>>();
  readonly #room: string;
  /** Images that weren't there, by how many times they were asked for again. */
  readonly #tries = new Map<string, number>();
  /** What the scene shown now names and wasn't there. */
  readonly #lacked = { images: new Set<string>(), packs: new Set<string>() };

  constructor(room: string) {
    this.#room = room;
  }

  async #fetch(hash: string): Promise<Response | null> {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null;
    const got = await fetch(`/api/rooms/${this.#room}/files/${hash}`, { headers: await headersFor(this.#room) }).catch(() => null);
    return got?.ok ? got : null;
  }

  /** The packs a document names, read; how many weren't there. One that failed is asked for again the next time. */
  async bring(packs: readonly string[]): Promise<number> {
    this.#askImagesAgain();
    // Said anew by whatever asks for them now.
    this.#lacked.images.clear();
    this.#lacked.packs.clear();
    return this.#bring(packs);
  }
  async #bring(packs: readonly string[]): Promise<number> {
    const read = await Promise.allSettled(
      packs.map((hash) => {
        let coming = this.#packs.get(hash);
        if (!coming) {
          this.#packs.set(hash, (coming = this.#read(hash)));
          coming.catch(() => this.#packs.delete(hash));
        }
        return coming.catch((error: unknown) => {
          this.#lacked.packs.add(hash);
          throw error;
        });
      }),
    );
    return read.filter((r) => r.status === "rejected").length;
  }
  /** Each of them is a new one to the materials, which ask for it again. */
  #askImagesAgain(): void {
    for (const [key, tries] of this.#tries) if (!assetOf(key)) this.#tries.set(key, tries + 1);
  }
  /** How many of the scene's images aren't there. */
  get imagesLacking(): number {
    return this.#lacked.images.size;
  }
  /**
   * Asks again for what wasn't there: an edit is in the scene before the file it names has gone up, which may take minutes, and may be the last one.
   * Whether any came, for the scene to be shown again with it.
   */
  async again(): Promise<boolean> {
    const { images, packs } = this.#lacked;
    if (!images.size && !packs.size) return false;
    this.#askImagesAgain();
    const came = await Promise.all([...[...images].map((key) => this.image(key)), ...[...packs].map(async (hash) => !(await this.#bring([hash])))]);
    return came.includes(true);
  }
  async #read(hash: string): Promise<void> {
    const got = await this.#fetch(hash);
    if (!got) throw new Error("a file of this scene isn't there");
    const files = unzipSync(new Uint8Array(await got.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as { meshes?: Record<string, string>; bases?: Record<string, { path: string; materials: [number, number][] }>; gltf?: Record<string, string> };
    const loader = new GLTFLoader(onlyElsewhere(new THREE.LoadingManager()));
    for (const [key, path] of Object.entries(manifest.meshes ?? {})) {
      const data = files[path];
      if (!data) continue;
      const base = baseIn(files, manifest, key);
      const { scene } = await loader.parseAsync(data.slice().buffer, "");
      this.objects.set(key, { parts: wholeDrawing([...scene.children], base?.materials.map(([, place]) => place) ?? [], null).parts, base });
    }
    for (const [source, path] of Object.entries(manifest.gltf ?? {})) {
      const data = files[path];
      if (!data) continue;
      const { readGltf } = await import("../lib/importGltf.ts");
      const read: ImportedGltf = await readGltf(source, data);
      for (const [index, parts] of read.parts) this.objects.set(`${source}#${index}`, { parts, base: null });
    }
  }

  /** An image of the scene, in the page's own store of them (materials/assets.ts); false when it isn't there. */
  image(key: string): Promise<boolean> {
    if (assetOf(key)) return Promise.resolve(true);
    let coming = this.#images.get(key);
    if (!coming) {
      coming = (async () => {
        const got = await this.#fetch(key);
        if (!got) return false;
        const name = decodeURIComponent(got.headers.get("x-file-name") ?? "") || key;
        await addAsset(name, got.headers.get("content-type") ?? "application/octet-stream", new Uint8Array(await got.arrayBuffer()));
        return true;
      })().catch(() => false);
      this.#images.set(key, coming);
      // Its upload may still be on its way: asked for again in a while (`again`), or when the scene next changes.
      void coming.then((there) => {
        if (there) return void this.#lacked.images.delete(key);
        this.#lacked.images.add(key);
        this.#images.delete(key);
        if (!this.#tries.has(key)) this.#tries.set(key, 0);
      });
    }
    return coming;
  }

  /** The scene's images for its materials. A map with a path alone has its image on its maker's computer. */
  readonly images: MaterialImages = {
    keyOf: (map) => String(this.#tries.get(String(map.params.asset ?? "")) ?? ""),
    mimeOf: (map) => assetOf(String(map.params.asset ?? ""))?.type,
    load: (map, ready, failed, absent) => {
      const key = String(map.params.asset ?? "");
      if (!key) return absent();
      void this.image(key).then(async (there) => {
        const asset = there && assetOf(key);
        if (!asset) return absent();
        if (NEEDS_DECODER.test(asset.name)) {
          const canvas = await decodeImage(asset.name, asset.bytes.slice().buffer as ArrayBuffer);
          return canvas ? ready(canvas) : failed(asset.name);
        }
        const image = new Image();
        const url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.type }));
        image.src = url;
        // Decoded off the page's thread, so what the scene's first frames wait for is the copy alone.
        await image.decode().then(() => ready(image), () => failed(asset.name));
        URL.revokeObjectURL(url);
      });
    },
  };
}
