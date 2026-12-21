// Mist's demo scenes: the Footsteps demo (steam round a door on dark water, frames 224 to 232, lit from behind),
// and smoke from a chimney blown past a box flying through it: a cylinder as a solid (by its mesh),
// a box as a moving one, one emitter on the chimney's top with warmth enough to lift, a wind, no walker.
import { cameraDefaults, DEFAULT_LAYER, emptyDocument, type Id, lightDefaults, type MaterialRecord, newId, type SceneDocument, type SceneNode, type SceneObject, trackId } from "@3js-studio/scene";
import * as THREE from "three";

import { footstepsScene } from "./footsteps.ts";
import { EMITTER, EMITTER_PARAMETERS, PARAMETERS, TYPE } from "./simulator.ts";

export const footstepsDemo = (): SceneDocument => footstepsScene({ from: 224, to: 232, stage: true }).doc;

/** Max's (x, y, z) in metres to three's Y-up place. */
const at = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];
/** A rotation looking from `eye` at `target`, in Max's axes: a camera or a light looks down its object space's −Z (three's local −Y). */
const aim = (eye: [number, number, number], target: [number, number, number]) => {
  const f = new THREE.Vector3(...at(...target)).sub(new THREE.Vector3(...at(...eye))).normalize();
  const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const u = new THREE.Vector3().crossVectors(r, f);
  const m = new THREE.Matrix4().makeBasis(r, f.clone().negate(), u.clone().negate());
  return new THREE.Quaternion().setFromRotationMatrix(m).toArray() as [number, number, number, number];
};

export function chimneyDemo(): SceneDocument {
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
  add("Ground", { kind: "primitive", type: "plane", params: { length: 60, width: 60, lengthSegs: 1, widthSegs: 1, mapCoords: true } }, {}, { material: material("Ground", "#2a2a28", 0.9) });
  const chimney = add("Chimney", { kind: "primitive", type: "cylinder", params: { radius: 0.25, height: 2.5, heightSegs: 1, capSegs: 1, sides: 24, smooth: true } }, { position: at(-1.6, 0, 0) }, { wireColor: "#a05a3c", material: material("Brick", "#6b3a28", 0.8) });
  const crate = add("Crate", { kind: "primitive", type: "box", params: { width: 0.6, length: 0.6, height: 0.6, widthSegs: 1, lengthSegs: 1, heightSegs: 1, mapCoords: true } }, { position: at(-0.9, -2, 3.0) }, { wireColor: "#d0b060", material: material("Crate", "#8a6a3a", 0.7) });
  const emitter = add("Smoke", { kind: "helper", type: EMITTER, params: { ...Object.fromEntries(EMITTER_PARAMETERS.map((p) => [p.name, p.default])), length: 0.4, width: 0.4, steam: 1, warmth: 5, variation: 0 } }, { position: at(-1.6, 0, 2.52) }, { wireColor: "#cfc6ff" });
  const params = {
    ...Object.fromEntries(PARAMETERS.map((p) => [p.name, p.default])),
    length: 6,
    width: 3,
    height: 4.5,
    cell: 0.04,
    voxel: 0.01,
    startFrame: 0,
    endFrame: 60,
    warmUp: 8,
    fill: 240,
    pace: 1,
    buoyancy: 1.2,
    stir: 0.15,
    stir_size: 0.3,
    cooling: 0.25,
    windDirection: 0,
    windSpeed: 0.45,
    gust: 0.15,
    warm_grain: 0.2,
    spot_grain: 0.06,
    dampXlo: 0.4,
    dampXhi: 0.6,
    dampYlo: 0.4,
    dampYhi: 0.4,
    fadeXlo: 0.3,
    fadeXhi: 0.6,
    fadeYlo: 0.3,
    fadeYhi: 0.3,
    droplets: 16,
    life: 9,
    dry: 0,
    low: 1,
    leave: 0.08,
    walker: 0,
    density: 30,
    color: "#9a968e",
    anisotropy: 0.2,
    solids: [{ node: chimney }, { node: crate }],
    emitters: [{ node: emitter }],
  };
  add("Chimney Smoke", { kind: "helper", type: TYPE, params: params as never }, { position: at(0.6, 0, 0) }, { wireColor: "#b9a7ff" });
  const pos = `node:${crate}/transform/position` as const;
  doc.animation = { start: 0, end: 60, fps: 30, tracks: { [trackId(pos)]: { path: pos, keys: [{ t: 0, v: at(-0.9, -2, 3.0), kind: "linear" }, { t: 60, v: at(-0.9, 2, 3.0), kind: "linear" }] } } } as SceneDocument["animation"];
  const camera = add("Smoke Cam", { kind: "camera", type: "physicalCamera", params: { ...cameraDefaults("physicalCamera"), focalLength: 30, filmWidth: 36, targeted: false, dof: false } }, { position: at(0.4, -9.5, 2.2), rotation: aim([0.4, -9.5, 2.2], [0.4, 0, 2.4]) }, { wireColor: "#d98a3d" });
  add("Sun", { kind: "light", type: "directLight", params: { ...lightDefaults("directLight"), overshoot: true, intensity: 3, color: "#fff1dd" } }, { position: at(4, 6, 8), rotation: aim([4, 6, 8], [0, 0, 0]) }, { wireColor: "#f0d870" });
  doc.renderSettings = { width: 960, height: 600, passes: 128, maxDepth: 8, time: "single", rangeStart: 0, rangeEnd: 60, every: 1, camera } as SceneDocument["renderSettings"];
  return doc;
}
