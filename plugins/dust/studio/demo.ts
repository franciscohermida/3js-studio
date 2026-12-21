// Dust's demo: a beam through dusty air in a dark room. Every lamp and flag is an ordinary scene object; the motes are the Dust object's.
import { cameraDefaults, DEFAULT_LAYER, emptyDocument, type Id, lightDefaults, type MaterialRecord, newId, type Params, type SceneDocument, type SceneNode, type SceneObject } from "@3js-studio/scene";
import * as THREE from "three";

import { SPEC, TYPE } from "./object.ts";

export type V3 = [number, number, number];
/** Max's axes (Z up) in three's (Y up), for places and turns. */
const C = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
export const at = (p: V3): V3 => [p[0], p[2], -p[1]];
/** A node's turn for an object whose own X, Y and Z (Max's) lie along these (Max's world). */
export function turn(x: V3, z: V3): [number, number, number, number] {
  const X = new THREE.Vector3(...x).normalize();
  const Z = new THREE.Vector3(...z).normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X).normalize();
  X.crossVectors(Y, Z);
  const m = C.clone().multiply(new THREE.Matrix4().makeBasis(X, Y, Z)).multiply(C.clone().invert());
  return new THREE.Quaternion().setFromRotationMatrix(m).toArray() as [number, number, number, number];
}
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** What a scene is added to: its records, and making a node. */
export function builder(doc: SceneDocument) {
  const material = (record: Omit<MaterialRecord, "id" | "maps">): Id => {
    const id = newId();
    (doc.materials ??= {})[id] = { id, maps: {}, ...record } as MaterialRecord;
    return id;
  };
  const add = (name: string, object: SceneObject["base"], place: Partial<SceneNode["transform"]>, more: Partial<SceneNode> = {}): Id => {
    const objectId = newId();
    doc.objects[objectId] = { id: objectId, base: object, modifiers: [] };
    const id = newId();
    doc.nodes[id] = { id, name, parent: null, object: objectId, layer: doc.layers[doc.currentLayer] ? doc.currentLayer : DEFAULT_LAYER, wireColor: "#8fb8de", transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], ...place }, ...more };
    return id;
  };
  const box = (w: number, l: number, h: number) => ({ kind: "primitive" as const, type: "box", params: { width: w, length: l, height: h, widthSegs: 1, lengthSegs: 1, heightSegs: 1, mapCoords: true } });
  return { material, add, box };
}

/** A camera at `eye` looking along `fwd` with the world's Z up (Max's axes), as a node's place and turn: it looks down its own −Z. */
export function cameraPlace(eye: V3, fwd: V3): Partial<SceneNode["transform"]> {
  const right = cross(fwd, [0, 0, 1]);
  return { position: at(eye), rotation: turn(right, [-fwd[0], -fwd[1], -fwd[2]]) };
}

/**
 * A square lamp behind flags, which leave a straight band with soft edges: the lamp shines along `dir`, and two
 * black boards `flagsAt` along its way leave an opening `half` wide either side across it, at the aim `distance` away.
 */
export function slash(doc: SceneDocument, name: string, o: { lamp: V3; dir: V3; across: V3; size: number; distance: number; flagsAt: number; half: number; radiance: number; color: string; boards?: [number, number] }): Id {
  const { add, box, material } = builder(doc);
  const lamp = add(name, { kind: "light", type: "planeLight", params: { ...lightDefaults("planeLight"), color: o.color, intensity: o.radiance, width: o.size, length: o.size, invisible: true } }, { position: at(o.lamp), rotation: turn(o.across, [-o.dir[0], -o.dir[1], -o.dir[2]]) }, { wireColor: "#f0d870" });
  const black = material({ name: `${name} Flag`, type: "physical", params: { baseColor: "#000000", roughness: 1, metalness: 0 } } as Omit<MaterialRecord, "id" | "maps">);
  const a = (o.half * o.flagsAt) / o.distance;
  // The boards' reach across and along the beam (0.9 and 1.1 m), far enough that the lamp's light can't pass round them.
  const [X, Y] = o.boards ?? [0.9, 1.1];
  const w = X - a;
  for (const side of [-1, 1]) {
    const mid = a + w / 2;
    const p: V3 = [0, 1, 2].map((k) => o.lamp[k]! + o.dir[k]! * o.flagsAt + o.across[k]! * side * mid) as V3;
    // A board w wide across the beam, 2Y along it, 2 mm thick, facing the lamp.
    add(`${name} Flag ${side < 0 ? "A" : "B"}`, box(w, 2 * Y, 0.002), { position: at(p), rotation: turn(o.across, o.dir) }, { wireColor: "#404040", material: black });
  }
  return lamp;
}

/** A plain dust object's params: the defaults, with these on top. */
export const dustParams = (over: Params): Params => ({ ...Object.fromEntries(SPEC.parameters.map((p) => [p.name, p.default])), ...over });

/**
 * The demo: a beam through dusty air. A dark room, and a hard beam of sun-bright light from a lamp beyond two flags high on the right,
 * falling across it; the camera, its back to where the beam lands, looks across the beam toward the dark with a 40 mm lens at f/2.8, focused where it crosses, so motes in the beam show as
 * specks and those before and behind it as faint discs.
 */
export function demoScene(): SceneDocument {
  const doc = emptyDocument();
  doc.units = "m";
  const { add, box, material } = builder(doc);
  const grey = (name: string, c: string, r: number) => material({ name, type: "physical", params: { baseColor: c, roughness: r, metalness: 0 } } as Omit<MaterialRecord, "id" | "maps">);
  add("Floor", box(6, 6, 0.05), { position: at([0, 0, -0.05]) }, { material: grey("Boards", "#3a3029", 0.7) });
  add("Back Wall", box(6, 0.1, 3.2), { position: at([0, 1.6, 0]) }, { material: grey("Plaster", "#3a3632", 0.9) });
  const lamp: V3 = [1.6, -1.6, 2.6];
  const aim: V3 = [0, 0.6, 0.6];
  const d = sub(aim, lamp);
  const distance = Math.hypot(...d);
  const dir = d.map((v) => v / distance) as V3;
  const a = cross(dir, [0, 0, 1]);
  const across = a.map((v) => v / Math.hypot(...a)) as V3;
  // Sun-bright where the beam falls: 100 on a surface facing it, against the room's 0.03.
  slash(doc, "Beam", { lamp, dir, across, size: 0.25, distance, flagsAt: 0.35, half: 0.12, radiance: (100 * distance * distance) / (0.25 * 0.25), color: "#fff1dc", boards: [1.5, 1.5] });
  add("Fill", { kind: "light", type: "planeLight", params: { ...lightDefaults("planeLight"), color: "#b8c8d8", intensity: 0.1, width: 2, length: 2, invisible: true } }, { position: at([-1.5, -2.6, 2.6]), rotation: turn([1, 0, 0], sub([-1.5, -2.6, 2.6], [0, 0, 1])) }, { wireColor: "#f0d870" });
  // The camera across the beam, its back to where the beam lands, focused where it crosses.
  // Square to the beam and level: the lamp, its flags and where the beam lands are all out of the frame, the room's dark front behind.
  const eye: V3 = [1.86, 0.77, 1.3];
  const target: V3 = [0.56, -0.17, 1.3];
  const fwdRaw = sub(target, eye);
  const fl = Math.hypot(...fwdRaw);
  const fwd = fwdRaw.map((v) => v / fl) as V3;
  const camera = add("Dust Cam", { kind: "camera", type: "physicalCamera", params: { ...cameraDefaults("physicalCamera"), focalLength: 40, filmWidth: 36, targeted: false, dof: true, fNumber: 2.8, customFocus: true, focusDistance: fl } }, cameraPlace(eye, fwd), { wireColor: "#d98a3d" });
  // The dust: a box of air round where the camera sees the beam; a dustier room than the defaults make, its motes a little larger.
  add("Dust", { kind: "helper", type: TYPE, params: dustParams({ fill: "box", box_width: 1200, box_length: 1200, box_height: 1200, per_litre: 40, size: 0.12, size_most: 0.8 }) }, { position: at(target) }, { wireColor: "#d6cdb8" });
  doc.animation = { start: 0, end: 120, fps: 30, tracks: {} } as unknown as SceneDocument["animation"];
  doc.renderSettings = { width: 720, height: 900, passes: 1024, maxDepth: 6, time: "single", rangeStart: 0, rangeEnd: 120, every: 1, camera } as SceneDocument["renderSettings"];
  return doc;
}
