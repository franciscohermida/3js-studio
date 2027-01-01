// A placed scene drawn from its own parts. The runtime's copy of it (bare: a skeleton that wears nothing) says where each part stands and which show;
// the views draw a flat list of meshes that follow it, sharing the geometry with every other copy of the same scene (generators.ts keeps them). So what
// only moves, hides or dims costs no cook, and a cook is of one scene, once, whoever places it.
import { MAX_TO_THREE } from "@3js-studio/cook";
import type { Asset, AssetCopy, Given } from "@3js-studio/runtime";
import { IN } from "@3js-studio/runtime/parts";
import { baseObjectOf, flagsOff, flagsWithin, type Id, interfaceNotes, lightScaled, INSIDE, lightsWherePlaced, metresPerUnit, type Path, renderedAs, type RenderFlags, type SceneDocument, type Value } from "@3js-studio/scene";
import * as THREE from "three";

import type { LightNow } from "./placedLights.ts";
import { edgeLines } from "./placement.ts";

/** One of the scenes a placement draws, itself first: which, and what is written in it. */
export interface PlannedScene {
  asset: Asset;
  written: ReadonlyMap<Path, Value>;
}
/** What a placement draws at some values. */
export interface Plan {
  /** By where each is (`Asset.walk`). */
  scenes: Map<string, PlannedScene>;
  /** What of it is cooked: at the same, only places, visibility, materials and lights differ. */
  shape: string;
  /** Those of the scenes whose geometry isn't cooked yet. */
  missing: PlannedScene[];
  problems: string[];
}
const notes = new WeakMap<SceneDocument, string[]>();
export function planOf(asset: Asset, given: Given, within: readonly string[]): Plan {
  const plan: Plan = { scenes: new Map(), shape: "", missing: [], problems: [] };
  const shape: unknown[] = [];
  asset.walk(
    given,
    within,
    (inner, written, at, say) => {
      plan.scenes.set(at, { asset: inner, written });
      shape.push([at, inner.file, inner.shaping(written)]);
      if (!inner.variant(written)) plan.missing.push({ asset: inner, written });
      let said = notes.get(inner.doc);
      if (!said) notes.set(inner.doc, (said = interfaceNotes(inner.doc)));
      said.forEach(say);
    },
    (problem) => plan.problems.push(problem),
  );
  plan.shape = JSON.stringify(shape);
  return plan;
}

/** What a mesh of a placement wears: the key of its material, of which scene, in which of the placement's scenes (for what that copy's inputs set). */
export interface Wearing {
  material: Id;
  scene?: string;
  at?: string;
  /** Where something there is off: the render flags of what it draws, in the scenes the placement brings (`CookedMesh.render`). */
  render?: RenderFlags;
}
export interface LivePart extends Wearing {
  /** The copy's own mesh, which it follows. */
  from: THREE.Mesh;
  /** The node it draws, after those that place the scene it is in, by "|", as a placement's changes name it. */
  node: string;
  shown: boolean;
}
/** Every mesh of a copy and of those inside it, shown or not. */
export function partsOf(copy: AssetCopy, at = "", round?: RenderFlags): LivePart[] {
  const out: LivePart[] = [];
  for (const { id } of copy.asset.nodes) {
    const shown = copy.shows(id);
    const render = flagsOff(flagsWithin(renderedAs(copy.asset.doc, id), round));
    for (const { mesh, material } of copy.meshesOf(id)) {
      if (!mesh.geometry.getAttribute("position")?.count) continue;
      const cut = material.lastIndexOf(IN);
      out.push({ from: mesh, node: (at && at.replaceAll("/", INSIDE) + INSIDE) + id, shown, at, ...(render && { render }), ...(cut < 0 ? { material, scene: copy.asset.file } : { material: material.slice(cut + IN.length), scene: material.slice(0, cut) }) });
    }
    const inner = copy.placed.get(id);
    if (inner) out.push(...partsOf(inner, at ? `${at}/${id}` : id, render));
  }
  return out;
}

/** From a copy's own space (metres, three's axes) into the object space of the node that places it. */
export const intoObject = (metres: number) => MAX_TO_THREE.clone().invert().multiply(new THREE.Matrix4().makeScale(1 / metres, 1 / metres, 1 / metres));

/** The lights a copy and those inside it give the scene round them, as the copy has them now. `metres`: a unit of the open scene. */
export function lightsOf(node: Id, copy: AssetCopy, metres: number): LightNow[] {
  copy.object.updateWorldMatrix(false, true);
  const into = intoObject(metres).multiply(copy.object.matrixWorld.clone().invert());
  const units = new THREE.Matrix4().makeScale(metres, metres, metres);
  const out: LightNow[] = [];
  const walk = (one: AssetCopy, at: string) => {
    const { asset, written } = one;
    const { doc } = asset;
    const k = metresPerUnit(doc);
    const cooked = asset.variant(written)?.lights;
    for (const { id, object } of asset.nodes) {
      // Hidden for good in its own scene, there only for what is linked under it: it lights nothing.
      if (!asset.shown.has(id)) continue;
      const place = () => into.clone().multiply(one.objectOf(id)!.matrixWorld);
      const of = object ? baseObjectOf(doc, object) : undefined;
      const base = of?.base;
      const under = `object:${of?.id}/base/params/`;
      const add = (type: string, params: Record<string, Value>, matrix: THREE.Matrix4, inside = "") => out.push({ id: `${at}/${id}${inside && `/${inside}`}`, type, params, matrix: matrix.multiply(units).elements, shown: one.shows(id) });
      if (base?.kind === "light" && lightsWherePlaced(base.type, base.params)) {
        // Off for good, it is none; one that an input or a clip switches is there from the start.
        const switched = written.has(`${under}enabled`) || Object.values(doc.animation?.tracks ?? {}).some((t) => t.path === `${under}enabled`);
        const params = { ...base.params } as Record<string, Value>;
        for (const [path, value] of written) if (path.startsWith(under)) params[path.slice(under.length)] = value;
        if (params.enabled !== false || switched) add(base.type, lightScaled(base.type, params, k / metres), place().multiply(asset.objectIn(id)));
      }
      for (const l of cooked?.get(id) ?? []) add(l.type, lightScaled(l.type, l.params, 1 / metres), place().multiply(l.at), l.inside);
      const inner = one.placed.get(id);
      if (inner) walk(inner, `${at}/${id}`);
    }
  };
  walk(copy, node);
  return out;
}

/** The lines the wireframe views draw of a geometry, shared as it is and freed with it. */
const lines = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry | null>();
export function linesOf(geometry: THREE.BufferGeometry): THREE.BufferGeometry | null {
  let made = lines.get(geometry);
  if (made === undefined) keepLines(geometry, (made = edgeLines(geometry)));
  return made;
}
/** The same, for a geometry that has moved in itself since they were made. */
export function edgesAnew(geometry: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const had = lines.get(geometry), now = edgeLines(geometry);
  if (had === undefined) keepLines(geometry, now);
  else if (had && now && had.getAttribute("position") === geometry.getAttribute("position") && had.index?.array === now.index?.array) {
    // Drawn on the geometry's own vertices, they have moved with it.
    had.boundingSphere = now.boundingSphere;
    return had;
  } else if (had && now) {
    // Theirs, in the geometry its lines are drawn with.
    had.copy(now);
    now.dispose();
    return had;
  }
  return now;
}
/** Lines that came with their geometry. */
export function keepLines(geometry: THREE.BufferGeometry, made: THREE.BufferGeometry | null): void {
  lines.set(geometry, made);
  if (!made) return;
  const gone = () => {
    geometry.removeEventListener("dispose", gone);
    made.dispose();
    lines.delete(geometry);
  };
  geometry.addEventListener("dispose", gone);
}
