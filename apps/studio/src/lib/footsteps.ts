// Footsteps in the scene (packages/scene footsteps.ts): read in any object's space, by the techniques that follow someone walking
// (a water's rings, a steam's walker), and placed by a person or an agent, one by one or spaced along a path, as Biped's
// Create Multiple Footsteps spaces them. Plugins read them here and never from each other.
import { animationOf, DEFAULT_LAYER, FOOTSTEP_SPEC, FOOTSTEP_TYPE, type Foot, type Id, metresPerUnit, newId, sampleTrack, type SceneDocument, type SceneNode, type SceneObject, trackId } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import * as THREE from "three";
import { ref } from "vue";

import { nextName } from "./names.ts";
import { currentTime } from "./animation.ts";
import { actions, deleteNodes, model, sceneView } from "./studio.ts";

/** Max's object space in three's (Y up). */
const TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** A node's world matrix at a frame (three's Y-up world), from its keys and its parents'. */
export function worldAt(doc: SceneDocument, id: Id, t: number): THREE.Matrix4 {
  const tracks = animationOf(doc).tracks;
  const out = new THREE.Matrix4();
  for (let at: Id | null = id, k = 0; at && k < 64; k++) {
    const node: SceneNode | undefined = doc.nodes[at];
    if (!node) break;
    const keyed = (part: string) => {
      const track = tracks[trackId(`node:${at}/transform/${part}`)];
      return track ? sampleTrack(track, t) : undefined;
    };
    const p = (keyed("position") as number[] | undefined) ?? node.transform.position;
    const q = (keyed("rotation") as number[] | undefined) ?? node.transform.rotation;
    const s = (keyed("scale") as number[] | undefined) ?? node.transform.scale;
    out.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...(p as [number, number, number])), new THREE.Quaternion(...(q as [number, number, number, number])), new THREE.Vector3(...(s as [number, number, number]))));
    at = node.parent;
  }
  return out;
}

/** A footstep as a technique reads it. */
export interface Step {
  id: Id;
  name: string;
  /** The frame it lands on, and that in seconds by the scene's frames a second. */
  frame: number;
  time: number;
  foot: Foot;
  strength: number;
  /** Where it lands, metres, in the space asked for (Max's axes: the world's, or an object's). */
  x: number;
  y: number;
  z: number;
  /** Which way its toes point, degrees from +X about Z in that space. */
  heading: number;
}

const isFootstep = (doc: SceneDocument, node: SceneNode) => {
  const base = node.object ? doc.objects[node.object]?.base : undefined;
  return base?.kind === "helper" && base.type === FOOTSTEP_TYPE ? base.params : null;
};

/**
 * The scene's footsteps by the frame they land on, in an object's own space (Max's axes, metres) or the world's (`space` null),
 * each read where it stands at its own landing frame. Hidden ones count: hiding a step hides its icon, not the step.
 */
export function stepsIn(doc: SceneDocument, space: Id | null = null): Step[] {
  const m = metresPerUnit(doc);
  const fps = animationOf(doc).fps || 30;
  const out: Step[] = [];
  for (const node of Object.values(doc.nodes)) {
    const p = isFootstep(doc, node);
    if (!p) continue;
    const frame = typeof p.frame === "number" ? p.frame : 0;
    const own = worldAt(doc, node.id, frame).multiply(TO_THREE);
    const rel = space ? worldAt(doc, space, frame).multiply(TO_THREE).invert().multiply(own) : new THREE.Matrix4().copy(TO_THREE).invert().multiply(own);
    const at = new THREE.Vector3().setFromMatrixPosition(rel);
    const x = new THREE.Vector3(1, 0, 0).transformDirection(rel);
    out.push({
      id: node.id,
      name: node.name,
      frame,
      time: frame / fps,
      foot: p.foot === "right" ? "right" : "left",
      strength: typeof p.strength === "number" ? p.strength : 1,
      x: at.x * m,
      y: at.y * m,
      z: at.z * m,
      heading: THREE.MathUtils.radToDeg(Math.atan2(x.y, x.x)),
    });
  }
  return out.sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));
}

/** A footstep to place: Max's world axes, the scene's units; heading in degrees about Z. */
export interface StepIn {
  position: [number, number, number];
  frame: number;
  foot: Foot;
  strength?: number;
  heading?: number;
  name?: string;
}

/** Makes footsteps; call inside a transaction. Answers their ids. */
export function placeSteps(steps: StepIn[]): Id[] {
  return steps.map((s) => {
    const object: SceneObject = { id: newId(), base: { kind: "helper", type: FOOTSTEP_TYPE, params: { frame: s.frame, foot: s.foot, strength: s.strength ?? 1 } }, modifiers: [] };
    const [x, y, z] = s.position;
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(s.heading ?? 0));
    const node: SceneNode = {
      id: newId(),
      name: s.name?.trim() || nextName(`Footstep ${s.foot === "left" ? "L" : "R"}`),
      parent: null,
      object: object.id,
      layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
      wireColor: s.foot === "left" ? "#6fb3e0" : "#e0906f",
      transform: { position: [x, z, -y], rotation: turn.toArray() as [number, number, number, number], scale: [1, 1, 1] },
    };
    model.set(`object:${object.id}`, object);
    model.set(`node:${node.id}`, node);
    return node.id;
  });
}

/** How steps are spaced along a path (Biped's Create Multiple Footsteps, in the scene's units and frames). */
export interface Along {
  /** From one foot to the next, along the path. */
  stepLength: number;
  /** Between the two feet's lines. */
  width: number;
  /** The frame the first foot lands on, and frames from one landing to the next. */
  first: number;
  every: number;
  start: Foot;
  strength: number;
  /** At most this many; as many as fit the path when left out. */
  count?: number;
}

/** A shape's lines in Max's world axes, in the scene's units, as drawn now: the path steps follow. */
export function pathOf(id: Id): THREE.Vector3[] {
  const lines = sceneView.partsOf(id).find((o): o is THREE.LineSegments => o instanceof THREE.LineSegments && o.userData.spline === true);
  const position = lines?.geometry.getAttribute("position");
  if (!lines || !position?.count) throw new Error(`${model.doc.nodes[id]?.name ?? id} isn't a shape: steps are spaced along a line or another shape.`);
  lines.updateWorldMatrix(true, false);
  const index = lines.geometry.getIndex();
  const toMax = (v: THREE.Vector3) => new THREE.Vector3(v.x, -v.z, v.y);
  const at = (k: number) => toMax(new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(k) : k).applyMatrix4(lines.matrixWorld));
  const count = index ? index.count : position.count;
  const out: THREE.Vector3[] = [];
  // Segments in pairs, end to end: each pair's start joins the last end.
  for (let k = 0; k + 1 < count; k += 2) {
    const a = at(k);
    const b = at(k + 1);
    if (!out.length || out.at(-1)!.distanceTo(a) > 1e-9) out.push(a);
    out.push(b);
  }
  return out;
}

/** The steps along a path's points, left and right of it in turn, each pointing along it. */
export function stepsAlong(points: THREE.Vector3[], a: Along): StepIn[] {
  const lengths = [0];
  for (let k = 1; k < points.length; k++) lengths.push(lengths[k - 1]! + points[k]!.distanceTo(points[k - 1]!));
  const total = lengths.at(-1)!;
  const out: StepIn[] = [];
  const most = a.count ?? Math.floor(total / Math.max(a.stepLength, 1e-9)) + 1;
  for (let k = 0, s = 0; k < most && s <= total + 1e-9; k++, s += a.stepLength) {
    let seg = 1;
    while (seg < points.length - 1 && lengths[seg]! < s) seg++;
    const p0 = points[seg - 1]!;
    const p1 = points[seg]!;
    const f = (s - lengths[seg - 1]!) / Math.max(lengths[seg]! - lengths[seg - 1]!, 1e-12);
    const at = p0.clone().lerp(p1, Math.min(Math.max(f, 0), 1));
    const dir = new THREE.Vector2(p1.x - p0.x, p1.y - p0.y).normalize();
    const foot: Foot = (k % 2 === 0) === (a.start === "left") ? "left" : "right";
    // Left of the way is +90° from it.
    const side = (foot === "left" ? 1 : -1) * (a.width / 2);
    out.push({ position: [at.x - dir.y * side, at.y + dir.x * side, at.z], frame: a.first + k * a.every, foot, strength: a.strength, heading: THREE.MathUtils.radToDeg(Math.atan2(dir.y, dir.x)) });
  }
  return out;
}

/** The Footsteps Along Path window is open. */
export const footstepsWindowOpen = ref(false);
/** Its action, registered as the window mounts (not as this module loads, inside studio.ts's import cycle). */
export function registerFootstepActions(): void {
  actions.register("footsteps.alongPath", () => (footstepsWindowOpen.value = !footstepsWindowOpen.value));
}

/** The defaults, in metres and 30 frames a second: an unhurried walk. */
export function alongDefaults(doc: SceneDocument): Along {
  const m = metresPerUnit(doc);
  return { stepLength: 0.7 / m, width: 0.2 / m, first: Math.round(currentTime.value), every: 15, start: "left", strength: 1 };
}

const stepOut = (s: Step) => ({ name: s.name, frame: s.frame, time: Number(s.time.toFixed(4)), foot: s.foot, strength: s.strength, position: [s.x, s.y, s.z].map((v) => Number(v.toFixed(4))), heading: Number(s.heading.toFixed(2)) });

/** The `footsteps` page tool: the scene's footsteps, placed one by one or along a path, or removed. */
export const FOOTSTEPS_TOOL: ToolDef = {
  name: "footsteps",
  description:
    "The scene's footsteps: where a foot lands (Max's world axes), which way its toes point (heading, degrees about Z, its own +X), the frame it lands on, which foot, how hard (strength, 1 an ordinary step). Helpers the renders never see, which the scene's techniques read when someone walks (a water's rings, a steam's walker). `add`: [{ position: [x, y, z] in the scene's units, frame, foot: \"left\" | \"right\", strength, heading, name }]; `along`: { path: a shape's name (a Line drawn where they walk), stepLength (foot to foot, scene units; 0.7 m), width (between the feet's lines; 0.2 m), first (frame of the first landing; the current frame), every (frames between landings; 15), start: \"left\" | \"right\", strength, count (as many as fit) }; `remove`: names, or \"all\". One undo step. Answers every footstep, in world metres, by frame.",
  inputSchema: {
    type: "object",
    properties: {
      add: { type: "array", items: { type: "object" } },
      along: { type: "object" },
      remove: { description: "Names of footsteps to delete, or \"all\"." },
    },
  },
  writes: true,
  run: (_s, a) => {
    const add = Array.isArray(a.add) ? (a.add as Record<string, unknown>[]) : [];
    const along = a.along && typeof a.along === "object" ? (a.along as Record<string, unknown>) : null;
    const remove = a.remove === "all" ? "all" : Array.isArray(a.remove) ? (a.remove as string[]) : [];
    if (add.length || along || remove.length) {
      model.transact("Footsteps", () => {
        const doc = model.doc;
        const gone = remove === "all" ? stepsIn(doc).map((s) => s.id) : remove.map((r) => {
          const node = doc.nodes[r] ?? Object.values(doc.nodes).find((n) => n.name === r);
          if (!node || !isFootstep(doc, node)) throw new Error(`There is no footstep ${r}.`);
          return node.id;
        });
        if (gone.length) deleteNodes(gone);
        const made: StepIn[] = add.map((s, k) => {
          const position = s.position;
          if (!Array.isArray(position) || position.length !== 3 || !position.every((v) => typeof v === "number")) throw new Error(`add[${k}] needs a position [x, y, z].`);
          return { position: position as [number, number, number], frame: Number(s.frame ?? 0), foot: s.foot === "right" ? "right" : "left", strength: Number(s.strength ?? 1), heading: Number(s.heading ?? 0), ...(typeof s.name === "string" && { name: s.name }) };
        });
        if (along) {
          const ref = String(along.path ?? "");
          const node = doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref);
          if (!node) throw new Error(`There is no path ${ref || "(none named)"}: name a shape.`);
          const d = alongDefaults(doc);
          const num = (k: keyof Along, v: number) => (typeof along[k] === "number" ? (along[k] as number) : v);
          made.push(
            ...stepsAlong(pathOf(node.id), {
              stepLength: num("stepLength", d.stepLength),
              width: num("width", d.width),
              first: num("first", d.first),
              every: num("every", d.every),
              start: along.start === "right" ? "right" : "left",
              strength: num("strength", d.strength),
              ...(typeof along.count === "number" && { count: along.count }),
            }),
          );
        }
        placeSteps(made);
      });
    }
    return { footsteps: stepsIn(model.doc).map(stepOut), spec: FOOTSTEP_SPEC.parameters.map((p) => p.name) };
  },
};
