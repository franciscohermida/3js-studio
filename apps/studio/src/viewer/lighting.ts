// The light a page shows a scene in, as the studio's views have it (lib/studio.ts, defaultLighting): a neutral light and room for any scene,
// dimmed where it has lights of its own; its Dome's image or its Sun's sky around it; its area lights and Suns, which the runtime leaves to
// whoever draws; all of it at the scene's view exposure.
import type { AssetCopy } from "@3js-studio/runtime";
import { shiningOf, sunAndSky } from "@3js-studio/renderers/sky";
import { baseObjectOf, directCone, lightScaled, lightTypeOf, metresPerUnit, type Params, type SceneDocument, type Value } from "@3js-studio/scene";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { PMREMGenerator, type WebGPURenderer } from "three/webgpu";

import { domeTexture } from "../lib/images.ts";
import type { RoomFiles } from "./files.ts";

type Casting = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;
/** Lights casting at once: each map takes one of the 16 samplers a shader may have, and a material's own images need the rest. */
const MOST_CASTING = 4;
/** The layer of what the camera doesn't see and lights do (an object not Visible to Camera). */
export const UNSEEN = 1;

export class Lighting {
  readonly #renderer: WebGPURenderer;
  readonly #world: THREE.Scene;
  readonly #room: THREE.Texture;
  /** What is around the scene in place of the room: whose it is, and its light. */
  #around: { key: string; target: { texture: THREE.Texture; dispose(): void } | null } = { key: "", target: null };
  /** Those made here: each with whether its node shows. */
  #made: { light: THREE.Light; shows: () => boolean }[] = [];
  #casting: Casting[] = [];
  /** The strength each light has of its own, and the one it was given for the exposure. */
  readonly #strengths = new WeakMap<THREE.Light, { own: number; given: number }>();
  #exposure = 1;
  /** Whether any of them casts: what is lit takes and throws shadows only then. */
  get casts(): boolean {
    return this.#casting.length > 0;
  }

  constructor(renderer: WebGPURenderer, world: THREE.Scene) {
    this.#renderer = renderer;
    this.#world = world;
    const pmrem = new PMREMGenerator(renderer);
    this.#room = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    world.environment = this.#room;
    world.add(new THREE.HemisphereLight(0xeef2f6, 0x4a525c, 1.1));
    const key = new THREE.DirectionalLight(0xfff6ea, 1.8);
    key.position.set(3, 5, 4);
    world.add(key);
  }

  /** Lights a scene just put in the world; `size`, the sphere round it. `later` when what is around it has come. */
  async light(doc: SceneDocument, copy: AssetCopy, size: THREE.Sphere, files: RoomFiles, later: () => void): Promise<void> {
    this.#made = [];
    this.#exposure = 2 ** (typeof doc.viewExposure === "number" ? doc.viewExposure : 0);
    const metres = metresPerUnit(doc);
    const lights = [...copy.asset.nodes].flatMap((node) => {
      const base = node.object && copy.asset.shown.has(node.id) ? baseObjectOf(doc, node.object)?.base : undefined;
      if (base?.kind !== "light" || base.params.enabled === false) return [];
      const type = lightTypeOf(base.type);
      return [{ node, type, params: base.params as Params, shows: () => copy.shows(node.id) }];
    });
    const dome = lights.find((l) => l.type === "domeLight" && l.shows());
    const sun = dome ? undefined : lights.find((l) => l.type === "sunLight" && l.params.sky !== false && l.shows());
    const strength = typeof dome?.params.intensity === "number" ? dome.params.intensity : 1;
    this.#world.environmentIntensity = (dome ? 0.55 * strength : sun ? 1 : lights.length ? 0.12 : 0.55) * this.#exposure;

    const stand = (light: THREE.Light, of: (typeof lights)[number]) => {
      light.applyMatrix4(copy.asset.objectIn(of.node.id));
      copy.objectOf(of.node.id)?.add(light);
      this.#made.push({ light, shows: of.shows });
    };
    const spaceOf = (id: string) => (copy.object.updateMatrixWorld(true), new THREE.Matrix4().multiplyMatrices(copy.objectOf(id)?.matrixWorld ?? new THREE.Matrix4(), copy.asset.objectIn(id)));
    // Its reflectance tables are a quarter of a megabyte: only for a scene with an area light.
    const areas = lights.filter((l) => l.type === "planeLight" || l.type === "discLight" || (l.type === "directLight" && directCone(l.params as Record<string, Value>)));
    if (areas.length) {
      const { previewLight } = await import("../lib/lightPreview.ts");
      for (const of of areas) {
        const light = previewLight(of.type, lightScaled(of.type, of.params as Record<string, Value>, metres) as Params, 1);
        if (light) stand(light, of);
      }
    }
    for (const of of lights) {
      if (of.type !== "sunLight") continue;
      const made = sunAndSky({ ...of.params, sky: false } as never, shiningOf(spaceOf(of.node.id)));
      const light = new THREE.DirectionalLight(made.color, made.intensity);
      light.position.set(0, 0, 0);
      light.target.position.set(0, 0, -1);
      light.add(light.target);
      stand(light, of);
    }
    this.#cast(copy, size);
    this.keep(copy);

    // What is around it.
    const image = typeof dome?.params.image === "string" ? dome.params.image : "";
    const sky = sun && sunAndSky(sun.params as never, shiningOf(spaceOf(sun.node.id)));
    const key = sky ? `sky ${sky.key}` : image && `dome ${image}`;
    if (key === this.#around.key) return;
    this.#around.key = key;
    const texture = sky ? sky.texture : image && (await files.image(image)) ? await domeTexture(image) : null;
    if (this.#around.key !== key) return;
    // Not there yet: tried again when the scene next changes.
    if (!texture && key) this.#around.key = "";
    const pmrem = new PMREMGenerator(this.#renderer);
    const target = texture ? pmrem.fromEquirectangular(texture) : null;
    pmrem.dispose();
    this.#world.environment = target?.texture ?? this.#room;
    this.#around.target?.dispose();
    this.#around.target = target;
    later();
  }

  /** After anything moved or was set: each light at its own strength times the exposure, those made here shown as their nodes are. */
  keep(copy: AssetCopy): void {
    for (const { light, shows } of this.#made) light.visible = shows();
    if (this.#exposure !== 1)
      copy.object.traverse((o) => {
        if (!(o instanceof THREE.Light)) return;
        const was = this.#strengths.get(o);
        if (was && o.intensity === was.given) return;
        const now = { own: o.intensity, given: o.intensity * this.#exposure };
        this.#strengths.set(o, now);
        o.intensity = now.given;
      });
    for (const light of this.#casting) light.shadow.needsUpdate = true;
  }

  /** The scene's first lights cast, each map laid over all of it, and drawn again only when something moved (`keep`). */
  #cast(copy: AssetCopy, size: THREE.Sphere): void {
    copy.object.updateMatrixWorld(true);
    const found: Casting[] = [];
    copy.object.traverse((o) => void ((o instanceof THREE.DirectionalLight || o instanceof THREE.SpotLight || o instanceof THREE.PointLight) && found.push(o)));
    this.#casting = found.slice(0, MOST_CASTING);
    const at = new THREE.Vector3();
    for (const light of this.#casting) {
      const { shadow } = light;
      light.castShadow = true;
      shadow.autoUpdate = false;
      shadow.camera.layers.enable(UNSEEN);
      shadow.mapSize.setScalar(light instanceof THREE.DirectionalLight ? 2048 : 1024);
      light.getWorldPosition(at);
      const far = at.distanceTo(size.center) + size.radius;
      if (light instanceof THREE.DirectionalLight) {
        // Its map is centred on the light: it stands off the scene, along the way it shines.
        const back = new THREE.Vector3(0, 0, 1).transformDirection(light.matrixWorld);
        const to = size.center.clone().addScaledVector(back, size.radius * 1.5);
        light.parent?.worldToLocal(to);
        light.position.copy(to);
        Object.assign(shadow.camera, { left: -size.radius, right: size.radius, top: size.radius, bottom: -size.radius, near: 0, far: size.radius * 3 });
        shadow.normalBias = (4 * size.radius) / shadow.mapSize.x;
      } else {
        Object.assign(shadow.camera, { near: far * 1e-3, far });
        shadow.normalBias = (2 * far) / shadow.mapSize.x / 4;
      }
      shadow.camera.updateProjectionMatrix();
    }
  }
}
