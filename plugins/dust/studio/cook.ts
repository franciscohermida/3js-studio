// Each Dust object drawn as its motes at the frame shown: the motes made from its settings (again only when they or the lens they
// fill change), walked to the frame, and built as one mesh hung in the object's own space, so the views draw it and every render (the
// tab's boa-ray, an exported scene) traces it as it traces any mesh: lit by the scene's lamps, shadowed by the scene, blurred by the
// camera's own lens. A picture or a render waits for the frame shown (settled.ts `waitBeforeDrawing`).
import { animationOf, type Id, metresPerUnit, type Params, type SceneDocument } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { shallowReactive, watch } from "vue";

import { currentTime } from "../../../apps/studio/src/lib/animation.ts";
import { materialFor } from "../../../apps/studio/src/lib/materials/build.ts";
import { setRenderMaterial } from "../../../apps/studio/src/lib/render/renderMaterial.ts";
import { waitBeforeDrawing } from "../../../apps/studio/src/lib/settled.ts";
import { docVersion, model, sceneView, viewports } from "../../../apps/studio/src/lib/studio.ts";
import { ALBEDO_BINS, binAlbedo, dustMesh, KINDS } from "../dust/mesh.ts";
import { type DustMade, makeMotes, Walk } from "../dust/motes.ts";
import type { DustSettings, DustView } from "../dust/settings.ts";
import { settingsOf, TYPE } from "./object.ts";

/** Join To Lens's budget: boa-ray's connections a pixel each pass. */
const LENS_CONNECTIONS = 0.25;

/** Max's object space in three's (Y up). */
const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** What the panel and the page tools say of a Dust object's motes. */
export interface CookState {
  frame: number;
  /** The lens it fills or hangs the near ones before: the camera's name, or none. */
  camera: string;
  motes?: number;
  spheres?: number;
  flakes?: number;
  fibres?: number;
  triangles?: number;
  /** Litres it fills. */
  litres?: number;
  ms?: { motes: number; walk: number; mesh: number };
  problem?: string;
}
export const cookStates = shallowReactive(new Map<Id, CookState>());

interface Held {
  key: string;
  made: DustMade;
  walk: Walk;
  s: DustSettings;
  mesh: THREE.Mesh;
  shown: string;
}
const held = new Map<Id, Held>();

/** The scene's Dust objects. */
export function dustObjects(doc: SceneDocument = model.doc): Id[] {
  return Object.values(doc.nodes)
    .filter((n) => {
      const base = n.object ? doc.objects[n.object]?.base : undefined;
      return base?.kind === "helper" && base.type === TYPE;
    })
    .map((n) => n.id);
}

export const paramsAt = (id: Id): Params | null => {
  const node = model.doc.nodes[id];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" && base.type === TYPE ? base.params : null;
};

/** A node's world (three's), with Max's object space in it. */
function spaceMatrix(id: Id): THREE.Matrix4 | null {
  const group = sceneView.groupOf(id);
  if (!group) return null;
  group.updateWorldMatrix(true, false);
  return group.matrixWorld.clone().multiply(TO_THREE);
}

/** The camera picked, else Render Setup's. */
function cameraOf(p: Params): Id | null {
  const picked = p.camera && typeof p.camera === "object" && !Array.isArray(p.camera) && typeof (p.camera as { node?: unknown }).node === "string" ? ((p.camera as { node: string }).node as Id) : null;
  return [picked, model.doc.renderSettings?.camera].find((c): c is Id => !!c && !!model.doc.nodes[c]) ?? null;
}

/**
 * The lens in the object's space, millimetres: the camera's place and axes as they stand at the frame shown, its film over its focal
 * length, and Render Setup's frame. A camera that moves fills the view of where it is now: Fill Box for dust a moving camera passes through.
 */
function viewOf(id: Id, camera: Id): DustView | null {
  const space = spaceMatrix(id);
  const own = spaceMatrix(camera);
  const node = model.doc.nodes[camera];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  if (!space || !own || base?.kind !== "camera") return null;
  const toLocal = space.clone().invert();
  const mm = metresPerUnit(model.doc) * 1000;
  const eye = new THREE.Vector3().setFromMatrixPosition(own).applyMatrix4(toLocal).multiplyScalar(mm);
  const dir = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).transformDirection(own).transformDirection(toLocal);
  const p = base.params as Params;
  const focal = typeof p.focalLength === "number" ? p.focalLength : 40;
  const film = typeof p.filmWidth === "number" ? p.filmWidth : 36;
  const r = model.doc.renderSettings;
  return {
    eye: eye.toArray(),
    right: dir(1, 0, 0).toArray(),
    up: dir(0, 1, 0).toArray(),
    fwd: dir(0, 0, -1).toArray(),
    k: film / focal,
    aspect: r?.width && r.height ? r.height / r.width : 1,
  };
}

/** Its materials, unless one is assigned: dust a mote's own grey, flakes glossy enough to glint, each kind in albedo bins. */
const own = new Map<number, THREE.Material>();
function materials(id: Id): THREE.Material | THREE.Material[] {
  const node = model.doc.nodes[id];
  const made = node?.material ? materialFor(model.doc, node.material) : null;
  if (made) return made;
  return KINDS.flatMap((kind, k) =>
    Array.from({ length: ALBEDO_BINS }, (_, bin) => {
      const at = k * ALBEDO_BINS + bin;
      let m = own.get(at);
      if (!m) {
        const color = new THREE.Color().setRGB(binAlbedo(bin), binAlbedo(bin), binAlbedo(bin), THREE.LinearSRGBColorSpace);
        // Opaque, both kinds: a ray leaving a surface starts a little off it, more than a mote's width, so nothing may pass through one.
        m = kind === "flake" ? new THREE.MeshPhysicalMaterial({ color, roughness: 0.2, metalness: 0, ior: 1.55, side: THREE.DoubleSide }) : new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0 });
        m.name = `Dust ${kind} ${binAlbedo(bin).toFixed(2)}`;
        own.set(at, m);
      }
      return m;
    }),
  );
}

/** Builds one object's motes for the frame shown, when anything it reads changed. */
export function cook(id: Id): void {
  const p = paramsAt(id);
  const space = sceneView.spaceOf(id);
  if (!p || !space) return;
  const fps = animationOf(model.doc).fps || 30;
  const frame = currentTime.value;
  const s = settingsOf(p, fps);
  const camera = cameraOf(p);
  const state: CookState = { frame, camera: camera ? (model.doc.nodes[camera]?.name ?? "") : "none" };
  try {
    const view = camera ? viewOf(id, camera) : null;
    if (s.fill === "view" && !view) throw new Error("Fill View needs a camera: pick one, or set Render Setup's.");
    const key = JSON.stringify([s, view && { ...view, eye: view.eye.map((v) => Math.round(v * 1e4)) }]);
    let h = held.get(id);
    const t0 = performance.now();
    if (!h || h.key !== key) {
      const made = makeMotes(s, view);
      h = { key, made, walk: new Walk(made, s), s, mesh: h?.mesh ?? new THREE.Mesh(new THREE.BufferGeometry()), shown: "" };
      held.set(id, h);
    }
    const t1 = performance.now();
    const scale = 0.001 / metresPerUnit(model.doc);
    const shown = JSON.stringify([key, frame, scale]);
    const mesh = h.mesh;
    // Join To Lens: boa-ray's camera connection for small things, asked of this mesh alone (the Node's user attributes). Its value is
    // the connections a pixel each pass: a quarter paid on both a close-up at f/5.6 (mostly in focus) and the f/2.8 demo.
    mesh.userData.userAttributes = p.lens_connect === false ? undefined : `boa_lens_connect=${LENS_CONNECTIONS};`;
    const looks = materials(id);
    mesh.material = looks;
    setRenderMaterial(mesh, looks);
    let walkMs = 0;
    let meshMs = 0;
    if (h.shown !== shown) {
      const built = dustMesh(h.made, h.walk, s, frame, scale);
      const t2 = performance.now();
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(built.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(built.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(built.index, 1));
      for (const g of built.groups) geometry.addGroup(g.start, g.count, Array.isArray(looks) ? g.material : 0);
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
      mesh.geometry.dispose();
      mesh.geometry = geometry;
      mesh.layers.set(LAYER.content);
      mesh.userData.studioId = id;
      mesh.name = `${model.doc.nodes[id]?.name ?? "Dust"} motes`;
      if (mesh.parent !== space) space.add(mesh);
      h.shown = shown;
      walkMs = t2 - t1;
      meshMs = performance.now() - t2;
      Object.assign(state, built.counts);
      viewports.value?.requestRender();
    } else {
      const was = cookStates.get(id);
      if (was) Object.assign(state, { motes: was.motes, spheres: was.spheres, flakes: was.flakes, fibres: was.fibres, triangles: was.triangles });
    }
    state.litres = Math.round(((s.fill === "box" ? s.box[0] * s.box[1] * s.box[2] : 0) / 1e6) * 10) / 10 || undefined;
    state.ms = { motes: Math.round((t1 - t0) * 10) / 10, walk: Math.round(walkMs * 10) / 10, mesh: Math.round(meshMs * 10) / 10 };
  } catch (error) {
    state.problem = error instanceof Error ? error.message : String(error);
  }
  cookStates.set(id, state);
}

/** Every Dust object built for what is shown now. */
export function cookAll(): Promise<void> {
  for (const id of dustObjects()) cook(id);
  return Promise.resolve();
}

/** Drops what an object no longer in the scene held. */
function forgetGone() {
  const live = new Set(dustObjects());
  for (const [id, h] of held)
    if (!live.has(id)) {
      h.mesh.removeFromParent();
      h.mesh.geometry.dispose();
      held.delete(id);
      cookStates.delete(id);
    }
}

/** What an object made, for the page tools and real time: its motes and their walk, as last cooked. */
export const madeOf = (id: Id): { made: DustMade; walk: Walk; s: DustSettings } | null => held.get(id) ?? null;

/** Starts following the scene: the frame and the document (the camera, its settings). */
export function startCooking(): void {
  let frameAsked = 0;
  const ask = () => {
    if (frameAsked) return;
    frameAsked = requestAnimationFrame(() => {
      frameAsked = 0;
      forgetGone();
      void cookAll();
    });
  };
  watch([docVersion, currentTime], ask);
  waitBeforeDrawing(() => {
    forgetGone();
    return cookAll();
  });
  ask();
}
