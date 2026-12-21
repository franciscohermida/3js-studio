// The Footsteps demo: the steam of the film's shot (README.md), made of scene objects. A door frame as seven Box solids and
// its slab as a Box on a hinge keyed to open, fourteen patches of steam as Mist Emitters, a breeze as the wind, three footsteps for the
// one who walks, and the simulator's box round them (x −2.4 to 2.72, y −3.2 to 1.92, 2 cm cells) with open sides.
import { DEFAULT_LAYER, emptyDocument, type Id, type MaterialRecord, newId, type SceneDocument, type SceneNode, type SceneObject, trackId } from "@3js-studio/scene";
import * as THREE from "three";

import CAMERA from "../film/camera.json" with { type: "json" };
import STEPS from "../film/steps.json" with { type: "json" };
import { FILM, FPS } from "../settings.ts";
import { EMITTER, EMITTER_PARAMETERS, PARAMETERS, TYPE } from "./simulator.ts";

/** The fourteen patches of steam: name, centre, half sizes, steam, warmth. */
export const FILM_SPOTS: [string, number, number, number, number, number, number][] = [
  ["right, the tall one", 0.98, -0.42, 0.22, 0.16, 1.0, 1.0],
  ["right, further out", 1.55, -0.3, 0.2, 0.2, 0.75, 0.85],
  ["right, low and near", 1.95, -0.85, 0.3, 0.2, 0.45, 0.45],
  ["left", -0.95, -0.36, 0.22, 0.16, 0.8, 0.85],
  ["left, far", -1.65, -0.15, 0.28, 0.22, 0.4, 0.5],
  ["in the doorway", 0.36, 0.02, 0.07, 0.1, 0.9, 0.7],
  ["behind, right", 0.8, 0.5, 0.28, 0.22, 0.34, 0.65],
  ["behind, left", -0.85, 0.55, 0.26, 0.22, 0.3, 0.65],
  ["on the path", 0.62, -1.05, 0.34, 0.26, 0.35, 0.3],
  ["in the beam, near the door", 0.4, -0.48, 0.1, 0.16, 0.45, 0.45],
  ["in the beam, further out", 0.5, -1.35, 0.14, 0.2, 0.4, 0.45],
  ["haze, right", 1.35, -0.45, 0.8, 0.42, 0.1, 0.06],
  ["haze, left", -1.25, -0.3, 0.7, 0.36, 0.08, 0.06],
  ["haze, behind", 0.1, 0.7, 1.1, 0.4, 0.07, 0.06],
];
/** The door frame, as the air goes round it: x0 x1 y0 y1 z0 z1 each. */
export const FILM_FRAME: [number, number, number, number, number, number][] = [
  [-0.475, -0.43, -0.06, 0.06, 0, 2.105],
  [0.43, 0.475, -0.06, 0.06, 0, 2.105],
  [-0.475, 0.475, -0.06, 0.06, 2.06, 2.105],
  [-0.515, -0.44, -0.085, -0.06, 0, 2.14],
  [0.44, 0.515, -0.085, -0.06, 0, 2.14],
  [-0.515, -0.44, 0.06, 0.085, 0, 2.14],
  [0.44, 0.515, 0.06, 0.085, 0, 2.14],
];
/** The door's slab on its hinge: the hinge, its centre from the hinge when shut, its size. */
const SLAB = { hinge: [-0.43, -0.066] as const, centre: [0.429, 0.027, 1.0345] as const, size: [0.854, 0.042, 2.045] as const };
/** Where the one who walks was before the first step: behind the door, then in the doorway. */
const WALKER_STARTS = [
  [4.7, 0.34, 0.45],
  [5.1, 0.36, -0.05],
];
/** The box round the door: its centre (its corner −2.4, −3.2 and 256 cells of 2 cm each way). */
export const FILM_BOX_CENTRE: [number, number, number] = [0.16, -0.64, 0];

/** Max's (x, y, z) in metres to three's Y-up place. */
const at = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];
/** A turn about the world's up (Max's Z), degrees. */
const yaw = (degrees: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees)).toArray() as [number, number, number, number];

export interface FootstepsOptions {
  /**
   * The frames written, and the door by frame: [frame, the hinge's turn about Z in degrees], linear between (−37 at rest: the
   * latch edge swung toward −Y, the camera's side); film/camera.json's when left out.
   */
  from: number;
  to: number;
  door?: [number, number][];
  /** A camera, a light behind the door and dark water, for rendering it. */
  stage?: boolean;
}

/** The Footsteps demo as a scene: the simulator, its emitters, its solids, the footsteps. Answers the scene and the simulator's id. */
export function footstepsScene(o: FootstepsOptions): { doc: SceneDocument; sim: Id } {
  const doc = emptyDocument();
  doc.units = "m";
  const material = (name: string, color: string, roughness: number): Id => {
    const id = newId();
    (doc.materials ??= {})[id] = { id, name, type: "physical", params: { baseColor: color, roughness, metalness: 0 }, maps: {} } as MaterialRecord;
    return id;
  };
  const add = (name: string, object: SceneObject["base"], place: Partial<SceneNode["transform"]>, more: Partial<SceneNode> = {}): Id => {
    const objectId = newId();
    doc.objects[objectId] = { id: objectId, base: object, modifiers: [] };
    const id = newId();
    doc.nodes[id] = { id, name, parent: null, object: objectId, layer: DEFAULT_LAYER, wireColor: "#8fb8de", transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], ...place }, ...more };
    return id;
  };
  const box = (w: number, l: number, h: number) => ({ kind: "primitive" as const, type: "box", params: { width: w, length: l, height: h, widthSegs: 1, lengthSegs: 1, heightSegs: 1, mapCoords: true } });

  if (o.stage) add("Water", { kind: "primitive", type: "plane", params: { length: 400, width: 400, lengthSegs: 1, widthSegs: 1, mapCoords: true } }, {}, { wireColor: "#3d6e9e", material: material("Water", "#05080b", 0.06) });
  const frameMaterial = material("Door Frame", "#3b2b1f", 0.7);
  const names = ["Jamb Left", "Jamb Right", "Head", "Stop Front Left", "Stop Front Right", "Stop Back Left", "Stop Back Right"];
  const solids: Id[] = FILM_FRAME.map((b, k) => add(names[k]!, box(b[1] - b[0], b[3] - b[2], b[5] - b[4]), { position: at((b[0] + b[1]) / 2, (b[2] + b[3]) / 2, b[4]) }, { wireColor: "#a07850", material: frameMaterial }));
  const hinge = add("Door Hinge", { kind: "helper", type: "dummy", params: { size: 0.1 } }, { position: at(SLAB.hinge[0], SLAB.hinge[1], 0) }, { wireColor: "#e0b060" });
  const [w, d, h] = SLAB.size;
  solids.push(add("Door", box(w, d, h), { position: at(SLAB.centre[0], SLAB.centre[1], SLAB.centre[2] - h / 2) }, { parent: hinge, wireColor: "#c08850", material: material("Door", "#2b1d14", 0.6) }));

  const emitters = FILM_SPOTS.map(([name, x, y, hx, hy, steam, warmth], k) =>
    add(`Steam ${name}`, { kind: "helper", type: EMITTER, params: { ...Object.fromEntries(EMITTER_PARAMETERS.map((p) => [p.name, p.default])), length: 2 * hx, width: 2 * hy, steam, warmth, variation: k } }, { position: at(x, y, 0) }, { wireColor: "#cfc6ff" }),
  );
  STEPS.forEach((s, k) => {
    const next = STEPS[k + 1] ?? s;
    const prev = STEPS[k - 1] ?? s;
    const heading = (Math.atan2(next.y - prev.y, next.x - prev.x) * 180) / Math.PI;
    add(`Step ${k + 1}`, { kind: "helper", type: "footstep", params: { frame: s.frame, foot: s.foot, strength: s.strength } }, { position: at(s.x, s.y, 0), rotation: yaw(heading) }, { wireColor: s.foot === "left" ? "#6fb3e0" : "#e0906f" });
  });

  const door = o.door ?? CAMERA.map((c) => [c.frame, c.door] as [number, number]);
  const warmUp = Math.max(12, (o.from + 360) / FPS);
  const params = {
    ...Object.fromEntries(PARAMETERS.map((p) => [p.name, p.default])),
    length: 5.12,
    width: 5.12,
    height: 0.88,
    cell: 0.02,
    dampXlo: 0.3,
    dampXhi: 0.32,
    dampYlo: 0.4,
    dampYhi: 0.42,
    // how far in from the box's sides the steam is whole
    fadeXlo: 0.4,
    fadeXhi: 0.72,
    fadeYlo: 1.0,
    fadeYhi: 0.62,
    startFrame: o.from,
    endFrame: o.to,
    // the air starts at frame −360 whatever is written
    warmUp,
    fill: FILM.fill,
    walkerStart: WALKER_STARTS,
    solids: solids.map((node) => ({ node })),
    emitters: emitters.map((node) => ({ node })),
  };
  const sim = add("Footsteps Steam", { kind: "helper", type: TYPE, params: params as never }, { position: at(...FILM_BOX_CENTRE) }, { wireColor: "#b9a7ff" });
  const rotation = `node:${hinge}/transform/rotation` as const;
  doc.animation = {
    start: o.from,
    end: o.to,
    fps: FPS,
    tracks: { [trackId(rotation)]: { path: rotation, keys: door.map(([t, a]) => ({ t, v: yaw(a), kind: "linear" as const })) } },
  } as SceneDocument["animation"];
  if (o.stage) {
    const camera = add("Steam Cam", { kind: "camera", type: "physicalCamera", params: { focalLength: 40, filmWidth: 36, shiftX: 0, shiftY: 0, targeted: false, targetDistance: 2.54, dof: false, fNumber: 8, customFocus: false, focusDistance: 2.54 } }, { position: [0.13, 2.4, 7], rotation: [0.6156614753256583, 0, 0, 0.7880107536067219] }, { wireColor: "#d98a3d" });
    add("Back Light", { kind: "light", type: "sphereLight", params: { enabled: true, color: "#ffffff", intensity: 3000, radius: 0.4, invisible: true, affectDiffuse: 1, affectSpecular: 1, affectReflections: true, bakedLight: "auto" } }, { position: [0.13, 0.9, -5] }, { wireColor: "#f0d870" });
    doc.renderSettings = { width: 960, height: 600, passes: 256, maxDepth: 8, time: "single", rangeStart: o.from, rangeEnd: o.to, every: 1, camera } as SceneDocument["renderSettings"];
  }
  return { doc, sim };
}
