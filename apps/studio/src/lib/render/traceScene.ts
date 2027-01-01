// What a path tracer reads: a plain scene mirroring what renders, built beside the views' own. The
// views' scene holds edge lines, light icons, grids, the gizmo and per-view material copies; a tracer
// walking it would render them, so it gets this one, which shares geometry and materials with the
// views and nothing else. `sync()` says whether anything changed, which is how edits and moved objects
// reach the tracer.
import { shiningOf, sunAndSky } from "@3js-studio/renderers/sky";
import { type Params, renderedAs } from "@3js-studio/scene";
import * as THREE from "three";

import { domeTexture, domeTextureNow } from "../images.ts";

import type { FogVolume } from "../lightView.ts";
import { fogGeometry } from "./fogGeometry.ts";
import { content, model, nodeIdOf, renderFlagsAt, sceneView } from "../studio.ts";
import { plainMaterialOf, renderMaterialOf } from "./renderMaterial.ts";
import { drawn } from "./vrscene.ts";

/** Whether a node renders: its own Renderable (Object Properties) and its layers', as in Max. */
export function renders(id: string | undefined): boolean {
  return renderedAs(model.doc, id ?? "").renderable;
}

// The sky of a scene with no lights of its own, as Max's default lighting stands in: a soft studio
// gradient, small and float, in the form every tracer reads (an equirectangular texture).
let sky: THREE.DataTexture | null = null;
function studioSky(): THREE.DataTexture {
  if (sky) return sky;
  const width = 64;
  const height = 32;
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    // Row 0 is the bottom of the image: straight down.
    const up = (y + 0.5) / height;
    const k = up < 0.5 ? 0.25 + up * 0.5 : 0.5 + (up - 0.5) * 1.1;
    for (let x = 0; x < width; x++) data.set([k, k, k * 1.04, 1], (y * width + x) * 4);
  }
  sky = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  sky.mapping = THREE.EquirectangularReflectionMapping;
  sky.colorSpace = THREE.LinearSRGBColorSpace;
  sky.minFilter = sky.magFilter = THREE.LinearFilter;
  sky.needsUpdate = true;
  return sky;
}

/**
 * A Fog Volume's material, as three-gpu-pathtracer's FogVolumeMaterial is (it reads `isFogVolumeMaterial`, `density` as
 * extinction a unit, the colour as the scattering albedo, `scatterAnisotropy`), without loading that package here.
 */
class FogMaterial extends THREE.MeshStandardMaterial {
  readonly isFogVolumeMaterial = true;
  density = 0.015;
  scatterAnisotropy = 0;
  constructor() {
    super({ transparent: true, opacity: 0.15, roughness: 1, metalness: 0 });
  }
}

const same = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((m, k) => m === b[k]));

export class TraceScene {
  readonly scene = new THREE.Scene();
  readonly #camera: THREE.Camera;
  // Until the scene has lights: a key light above and to the front left of the camera, placed from
  // the scene's bounds, as vrscene.ts gives boa-ray.
  #key = new THREE.RectAreaLight(new THREE.Color(1, 0.97, 0.92), 9, 1, 1);

  /** `plain`: for a tracer that can't run three's nodes (MuTracer), each material's plain twin. */
  readonly #materialOf: (mesh: THREE.Mesh) => THREE.Material | THREE.Material[];
  constructor(camera: THREE.Camera, plain = false) {
    this.#materialOf = plain ? plainMaterialOf : renderMaterialOf;
    this.#camera = camera;
  }

  #placeKey(wanted: boolean): boolean {
    if (!wanted) {
      if (!this.#key.parent) return false;
      this.#key.removeFromParent();
      return true;
    }
    const bounds = new THREE.Box3();
    for (const copy of this.#meshes.values()) {
      const of = copy instanceof THREE.InstancedMesh ? copy : copy.geometry;
      if (!of.boundingBox) of.computeBoundingBox();
      bounds.union(of.boundingBox!.clone().applyMatrix4(copy.matrix));
    }
    if (bounds.isEmpty()) return false;
    const centre = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 1);
    const toCamera = this.#camera.getWorldPosition(new THREE.Vector3()).sub(centre).setY(0).normalize();
    if (!toCamera.lengthSq()) toCamera.set(0, 0, 1);
    const side = new THREE.Vector3().crossVectors(up, toCamera).normalize();
    // Placed once for these bounds: it doesn't swing round as the view orbits.
    const key = `${centre.toArray()}/${radius}`;
    if (this.#key.parent && this.#keyFor === key) return false;
    this.#keyFor = key;
    const at = centre.clone().addScaledVector(toCamera, radius * 1.6).addScaledVector(side, -radius * 1.4).addScaledVector(up, radius * 2.2);
    this.#key.position.copy(at);
    this.#key.lookAt(centre);
    this.#key.width = this.#key.height = radius;
    this.#key.updateMatrixWorld(true);
    if (!this.#key.parent) this.scene.add(this.#key);
    return true;
  }
  #keyFor = "";
  #dome: { key: string; texture: THREE.DataTexture } | null = null;

  /** A dome as all of them read one: an even equirectangular texture of its colour and strength. */
  #domeSky(params: Params): THREE.Texture {
    const image = typeof params.image === "string" && params.image ? domeTextureNow(params.image) : null;
    if (image) {
      this.scene.environmentIntensity = this.scene.backgroundIntensity = typeof params.intensity === "number" ? params.intensity : 1;
      return image;
    }
    this.scene.environmentIntensity = this.scene.backgroundIntensity = 1;
    const color = new THREE.Color(typeof params.color === "string" ? params.color : "#ffffff");
    const intensity = typeof params.intensity === "number" ? params.intensity : 1;
    const key = `${color.getHexString()}/${intensity}`;
    if (this.#dome?.key === key) return this.#dome.texture;
    this.#dome?.texture.dispose();
    const data = new Float32Array(4 * 2 * 4);
    for (let k = 0; k < 8; k++) data.set([color.r * intensity, color.g * intensity, color.b * intensity, 1], k * 4);
    const texture = new THREE.DataTexture(data, 4, 2, THREE.RGBAFormat, THREE.FloatType);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = THREE.LinearSRGBColorSpace;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    this.#dome = { key, texture };
    return texture;
  }
  #meshes = new Map<THREE.Mesh, THREE.Mesh>();
  #lights = new Map<THREE.Light, THREE.Light>();
  readonly #places = new WeakMap<THREE.BufferAttribute, number>();
  #placesMade = 0;
  /** Tells one list of places from another, which have no id of their own. */
  #placesId(of: THREE.BufferAttribute): number {
    let id = this.#places.get(of);
    if (!id) this.#places.set(of, (id = ++this.#placesMade));
    return id;
  }
  /** Each copy's geometry as last seen, its attributes' versions too: an edit in place counts as a new geometry. */
  #shapes = new Map<THREE.Mesh, string>();
  /** Whether the last sync saw geometry come, go or change (not only places, materials, lights or the environment). */
  geometryChanged = false;

  /**
   * Fog Volumes, as meshes of fog for the tracers: a fog material (FogMaterial: extinction a unit as its density,
   * the colour its scattering albedo) fills the box or sphere; a tracer without fog volumes leaves them out by
   * `userData.fogVolume` (MuTracer's adapter, with a note). Its shape is new geometry; its colour, density and place are not.
   */
  #fogs = new Map<THREE.Object3D, { mesh: THREE.Mesh; shape: string; look: string }>();
  #syncFogs(fogs: Set<THREE.Object3D>): boolean {
    let changed = false;
    for (const source of fogs) {
      const fog = source.userData.fogVolume as FogVolume;
      let made = this.#fogs.get(source);
      const shape = fog.shape === "sphere" ? `s/${fog.radius}` : `b/${fog.width}/${fog.length}/${fog.height}`;
      if (!made || made.shape !== shape) {
        const geometry = fogGeometry(fog);
        if (made) {
          made.mesh.geometry.dispose();
          made.mesh.geometry = geometry;
        } else {
          const mesh = new THREE.Mesh(geometry, new FogMaterial());
          mesh.matrixAutoUpdate = false;
          this.scene.add(mesh);
          made = { mesh, shape, look: "" };
          this.#fogs.set(source, made);
        }
        made.shape = shape;
        this.geometryChanged = true;
        changed = true;
      }
      const look = `${fog.color}/${fog.extinction}/${fog.anisotropy}/${fog.scatterGI}`;
      if (made.look !== look) {
        const m = made.mesh.material as FogMaterial;
        m.color.set(fog.color);
        m.density = fog.extinction;
        m.scatterAnisotropy = fog.anisotropy;
        m.needsUpdate = true;
        made.mesh.userData.fogVolume = fog;
        made.look = look;
        changed = true;
      }
      if (!made.mesh.matrix.equals(source.matrixWorld)) {
        made.mesh.matrix.copy(source.matrixWorld);
        made.mesh.matrixWorldNeedsUpdate = true;
        changed = true;
      }
    }
    for (const [source, made] of this.#fogs)
      if (!fogs.has(source)) {
        made.mesh.removeFromParent();
        made.mesh.geometry.dispose();
        (made.mesh.material as THREE.Material).dispose();
        this.#fogs.delete(source);
        this.geometryChanged = true;
        changed = true;
      }
    return changed;
  }

  /** Brings the mirror up to date; true when something a render would show changed. */
  sync(): boolean {
    let changed = false;
    this.geometryChanged = false;
    const shapeOf = (g: THREE.BufferGeometry) => `${g.uuid}/${g.index?.version ?? ""}/${Object.values(g.attributes).map((a) => ("version" in a ? a.version : 0)).join(",")}/${g.drawRange.start},${g.drawRange.count}`;
    content.updateMatrixWorld(true);
    const meshes = new Set<THREE.Mesh>();
    const lights = new Set<THREE.Light>();
    const fogs = new Set<THREE.Object3D>();
    content.traverse((o) => {
      if (o.userData.fogVolume) {
        if (drawnChain(o) && renders(nodeIdOf(o) ?? undefined)) fogs.add(o);
      } else if (o instanceof THREE.Light) {
        // Turned off, or on a hidden node: a preview light stays out.
        if (o.visible && drawnChain(o) && renders(nodeIdOf(o) ?? undefined)) lights.add(o);
      } else if (o instanceof THREE.Mesh && !o.userData.helper && drawn(o) && renderFlagsAt(o).renderable && o.geometry.getAttribute("position")?.count) meshes.add(o);
    });
    for (const source of meshes) {
      let copy = this.#meshes.get(source);
      if (!copy) {
        copy = source instanceof THREE.InstancedMesh ? new THREE.InstancedMesh(source.geometry, undefined, 0) : new THREE.Mesh();
        copy.matrixAutoUpdate = false;
        this.#meshes.set(source, copy);
        this.scene.add(copy);
        changed = true;
      }
      // A mesh of many copies: their places are read with the geometry, by both tracers.
      let shape = shapeOf(source.geometry);
      if (source instanceof THREE.InstancedMesh && copy instanceof THREE.InstancedMesh) {
        shape += `/${this.#placesId(source.instanceMatrix)}/${source.instanceMatrix.version}/${source.count}`;
        if (this.#shapes.get(copy) !== shape) {
          copy.instanceMatrix = source.instanceMatrix;
          copy.count = source.count;
          copy.boundingBox = null;
        }
      }
      if (this.#shapes.get(copy) !== shape) {
        this.#shapes.set(copy, shape);
        this.geometryChanged = true;
        changed = true;
      }
      const material = this.#materialOf(source);
      if (copy.geometry !== source.geometry || !same(copy.material, material)) {
        copy.geometry = source.geometry;
        copy.material = material;
        changed = true;
      }
      if (!copy.matrix.equals(source.matrixWorld)) {
        copy.matrix.copy(source.matrixWorld);
        copy.matrixWorldNeedsUpdate = true;
        changed = true;
      }
      // Object Properties' ray visibility, for the tracers that follow it (three-gpu-pathtracer: Cast Shadows).
      const { castShadows, visibleToCamera, visibleToReflections } = renderFlagsAt(source);
      const render = { castShadows, visibleToCamera, visibleToReflections };
      const was = copy.userData.render as typeof render | undefined;
      if (!was || was.castShadows !== render.castShadows || was.visibleToCamera !== render.visibleToCamera || was.visibleToReflections !== render.visibleToReflections) {
        copy.userData.render = render;
        changed = true;
      }
    }
    for (const [source, copy] of this.#meshes)
      if (!meshes.has(source)) {
        copy.removeFromParent();
        this.#meshes.delete(source);
        this.#shapes.delete(copy);
        this.geometryChanged = true;
        changed = true;
      }
    for (const source of lights) {
      let copy = this.#lights.get(source);
      if (!copy) {
        copy = source.clone(false);
        // A spot's or sun's direction is read from its target, in the world.
        if (copy instanceof THREE.SpotLight || copy instanceof THREE.DirectionalLight) this.scene.add(copy.target);
        this.#lights.set(source, copy);
        this.scene.add(copy);
        changed = true;
      }
      changed = placeLight(source, copy) || changed;
    }
    for (const [source, copy] of this.#lights)
      if (!lights.has(source)) {
        if (copy instanceof THREE.SpotLight || copy instanceof THREE.DirectionalLight) copy.target.removeFromParent();
        copy.removeFromParent();
        this.#lights.delete(source);
        changed = true;
      }
    changed = this.#syncFogs(fogs) || changed;
    // A dome is the environment; the stand-ins are for a scene with no lights at all.
    const shining = sceneView.lights().filter((l) => l.params.enabled !== false && renders(l.node));
    const hasLight = shining.length > 0;
    const dome = shining.find((l) => l.type === "domeLight");
    // A Sun with Sky on is the environment where there is no Dome: the same image the views and boa-ray get.
    const sun = dome ? undefined : shining.find((l) => l.type === "sunLight" && l.params.sky !== false);
    const sky = sun ? sunAndSky(sun.params, shiningOf(sun.space)).texture : null;
    if (sky) this.scene.environmentIntensity = this.scene.backgroundIntensity = 1;
    const environment = dome ? this.#domeSky(dome.params) : sky ? sky : hasLight ? null : studioSky();
    // A dome's image turned about the vertical (the tracers read three's environment rotation).
    const turned = dome && typeof dome.params.horizontalRotation === "number" ? THREE.MathUtils.degToRad(dome.params.horizontalRotation) : 0;
    if (this.scene.environmentRotation.y !== turned) {
      this.scene.environmentRotation.y = this.scene.backgroundRotation.y = turned;
      changed = true;
    }
    if (this.scene.environment !== environment) {
      this.scene.environment = environment;
      this.scene.background = environment;
      changed = true;
    }
    changed = this.#placeKey(!hasLight) || changed;
    return changed;
  }
}

/**
 * The images of the domes that shine, read: a render that starts before then would light its first frames with the
 * dome's plain colour (a viewport's trace takes the image when it arrives; a still or a sequence's frame doesn't wait).
 */
export async function domesRead(): Promise<void> {
  const images = sceneView.lights().filter((l) => l.type === "domeLight" && l.params.enabled !== false && typeof l.params.image === "string" && l.params.image).map((l) => l.params.image as string);
  await Promise.all(images.map((image) => domeTexture(image)));
}

const up = new THREE.Vector3(0, 1, 0);
const drawnChain = (o: THREE.Object3D) => {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

const position = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const scale = new THREE.Vector3();

function placeLight(source: THREE.Light, copy: THREE.Light): boolean {
  source.matrixWorld.decompose(position, quaternion, scale);
  // The light's own strength, not as the views' exposure scales it (studio.ts).
  const intensity = typeof source.userData.unexposed === "number" ? (source.userData.unexposed as number) : source.intensity;
  let changed = !copy.position.equals(position) || !copy.quaternion.equals(quaternion) || copy.intensity !== intensity || !copy.color.equals(source.color);
  copy.position.copy(position);
  copy.quaternion.copy(quaternion);
  copy.intensity = intensity;
  copy.color.copy(source.color);
  // What an area light stands for (lightView's `LightArea`): a disc, a sphere, Invisible.
  const area = JSON.stringify(source.userData.area ?? null);
  if (JSON.stringify(copy.userData.area ?? null) !== area) {
    copy.userData.area = source.userData.area;
    changed = true;
  }
  if (source instanceof THREE.RectAreaLight && copy instanceof THREE.RectAreaLight) {
    changed ||= copy.width !== source.width || copy.height !== source.height;
    copy.width = source.width;
    copy.height = source.height;
  }
  if ((source instanceof THREE.SpotLight || source instanceof THREE.DirectionalLight) && (copy instanceof THREE.SpotLight || copy instanceof THREE.DirectionalLight)) {
    source.target.getWorldPosition(position);
    changed ||= !copy.target.position.equals(position);
    copy.target.position.copy(position);
    // Tracers aim it by the target's world matrix (three-gpu-pathtracer reads `target.matrixWorld`).
    copy.target.updateMatrixWorld(true);
  }
  // MuTracer keeps a light its adapter made (a disc, a sphere) until this revision moves.
  if (changed) copy.userData.mutracerVersion = ((copy.userData.mutracerVersion as number | undefined) ?? 0) + 1;
  copy.updateMatrixWorld(true);
  return changed;
}
