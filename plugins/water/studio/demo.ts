// Water's demo scene, a shot of the film this water was made for (README.md). A door standing in black, still water at night, opening over the first seconds;
// someone unseen walks from it toward the lens, and all that shows is the ring each step leaves in the light lying on the water.
// The water is the film's (params.json), the three footsteps its steps (frames 168, 228 and 270), the camera its camera keyed as
// it moves, and one warm light behind the doorway, low, so its light lies on the water as a streak the rings break up.
//
// With Mist turned on, the demo is Mist's Footsteps demo (its door, its footsteps, its steam round the door) with this water
// merged into it (index.ts): `pieces` leaves out the door and the steps the setup already has. The plugins talk through the scene:
// Water runs Mist's demo action and finds its door by name.
import { cameraDefaults, DEFAULT_LAYER, emptyDocument, type Id, lightDefaults, type MaterialRecord, newId, type SceneDocument, type SceneNode, type SceneObject, trackId } from "@3js-studio/scene";
import * as THREE from "three";

import CAMERA from "../film/camera.json" with { type: "json" };
import STEPS from "../film/steps.json" with { type: "json" };
import { FILM, loadSteps } from "../water/params.ts";
import { SPEC, TYPE } from "./surface.ts";

/** Max's (x, y, z) in metres to three's Y-up place. */
const at = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];
/** A turn about the world's up (Max's Z), degrees. */
const yaw = (degrees: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees)).toArray() as [number, number, number, number];
/** A camera at `from` looking at `to` (Max's axes), as a node's turn: it looks down its own −Z, its +Y up. */
function aim(from: THREE.Vector3, to: THREE.Vector3): [number, number, number, number] {
  const f = new THREE.Vector3(...at(to.x, to.y, to.z)).sub(new THREE.Vector3(...at(from.x, from.y, from.z))).normalize();
  const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const u = new THREE.Vector3().crossVectors(r, f);
  // The node's local X is right, its −Y (Max's −Z in three's turn) the view, its −Z (Max's +Y) up.
  const m = new THREE.Matrix4().makeBasis(r, f.clone().negate(), u.clone().negate());
  return new THREE.Quaternion().setFromRotationMatrix(m).toArray() as [number, number, number, number];
}

/** The film's door (Mist's Footsteps demo keeps the same): its frame as the air goes round it, and the slab on its hinge. */
const FRAME: [number, number, number, number, number, number][] = [
  [-0.475, -0.43, -0.06, 0.06, 0, 2.105],
  [0.43, 0.475, -0.06, 0.06, 0, 2.105],
  [-0.475, 0.475, -0.06, 0.06, 2.06, 2.105],
  [-0.515, -0.44, -0.085, -0.06, 0, 2.14],
  [0.44, 0.515, -0.085, -0.06, 0, 2.14],
  [-0.515, -0.44, 0.06, 0.085, 0, 2.14],
  [0.44, 0.515, 0.06, 0.085, 0, 2.14],
];
const SLAB = { hinge: [-0.43, -0.066] as const, size: [0.856, 0.042, 2.045] as const, base: 0.012 };

/** The door's hinge in the demo, by name: the draught follows it (Mist's Footsteps demo names its own the same). */
export const HINGE = "Door Hinge";

/**
 * The demo's scene. `pieces`: only the water, its camera and its lights, for merging into a scene that has the door and the steps
 * already (Mist's Footsteps demo).
 */
export function demoScene(pieces = false): SceneDocument {
  const doc = emptyDocument();
  doc.units = "m";
  const material = (record: Omit<MaterialRecord, "id" | "maps">): Id => {
    const id = newId();
    (doc.materials ??= {})[id] = { id, maps: {}, ...record } as MaterialRecord;
    return id;
  };
  const physical = (name: string, color: string, roughness: number) => material({ name, type: "physical", params: { baseColor: color, roughness, metalness: 0 } } as Omit<MaterialRecord, "id" | "maps">);
  const add = (name: string, object: SceneObject["base"], place: Partial<SceneNode["transform"]>, more: Partial<SceneNode> = {}): Id => {
    const objectId = newId();
    doc.objects[objectId] = { id: objectId, base: object, modifiers: [] };
    const id = newId();
    doc.nodes[id] = { id, name, parent: null, object: objectId, layer: DEFAULT_LAYER, wireColor: "#8fb8de", transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], ...place }, ...more };
    return id;
  };
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => ({ kind: "primitive" as const, type: "box", params: { width: x1 - x0, length: y1 - y0, height: z1 - z0, widthSegs: 1, lengthSegs: 1, heightSegs: 1, mapCoords: true } });

  // The water: the film's, its material the film's (OpenPBR, a dark warm body that light lying on the water shows on).
  const m = FILM.material;
  const waterMaterial = material({ name: "Water", type: "openPBR", params: { base_color: m.base_color, base_weight: m.base_weight, specular_roughness: m.specular_roughness, specular_ior: m.specular_ior } } as Omit<MaterialRecord, "id" | "maps">);
  const params: Record<string, unknown> = Object.fromEntries(SPEC.parameters.map((p) => [p.name, p.default]));
  add("Water", { kind: "helper", type: TYPE, params: params as never }, {}, { wireColor: "#3d6e9e", material: waterMaterial });

  // The door's frame and the door on its hinge, opening toward the camera as the film's does (its angle by frame, film/camera.json).
  let hinge: Id | null = null;
  if (!pieces) {
    const frameMaterial = physical("Door Frame", "#3b2b1f", 0.7);
    const names = ["Jamb Left", "Jamb Right", "Head", "Stop Front Left", "Stop Front Right", "Stop Back Left", "Stop Back Right"];
    FRAME.forEach((b, k) => add(names[k]!, box(...b), { position: at((b[0] + b[1]) / 2, (b[2] + b[3]) / 2, b[4]) }, { wireColor: "#a07850", material: frameMaterial }));
    hinge = add(HINGE, { kind: "helper", type: "dummy", params: { size: 0.1 } }, { position: at(SLAB.hinge[0], SLAB.hinge[1], 0) }, { wireColor: "#e0b060" });
    const [w, d, h] = SLAB.size;
    add("Door", box(-w / 2, w / 2, -d / 2, d / 2, 0, h), { position: [0.429, SLAB.base, -0.027] }, { parent: hinge, wireColor: "#c08850", material: physical("Door", "#8a8378", 0.55) });
    // The draught follows the door (it is off while its gain is 0, as the film's).
    params.draught_door = { node: hinge };
  }

  // The film's three steps, each pointing along the walk (the original reads the walk's way from the steps on either side).
  for (const [k, s] of pieces ? [] : loadSteps(STEPS).entries()) {
    const raw = STEPS[k]!;
    const objectId = newId();
    doc.objects[objectId] = { id: objectId, base: { kind: "helper", type: "footstep", params: { frame: raw.frame, foot: s.foot, strength: s.strength } }, modifiers: [] };
    const id = newId();
    doc.nodes[id] = { id, name: `Step ${k + 1}`, parent: null, object: objectId, layer: DEFAULT_LAYER, wireColor: s.foot === "left" ? "#6fb3e0" : "#e0906f", transform: { position: at(s.x, s.y, 0), rotation: yaw(s.heading), scale: [1, 1, 1] } };
  }

  // The film's camera, keyed where it moves, and the door's opening with it.
  const cameraParams = { ...cameraDefaults("physicalCamera"), focalLength: 35, filmWidth: 36, shiftX: 0, shiftY: 5, targeted: false, dof: false };
  const first = CAMERA[0]!;
  const camera = add("Film Cam", { kind: "camera", type: "physicalCamera", params: cameraParams }, { position: at(...(first.pos as [number, number, number])), rotation: aim(new THREE.Vector3(...first.pos), new THREE.Vector3(...first.target)) }, { wireColor: "#d98a3d" });
  const keys = CAMERA.filter((c, k) => k === 0 || k === CAMERA.length - 1 || JSON.stringify([c.pos, c.target, c.door]) !== JSON.stringify([CAMERA[k - 1]!.pos, CAMERA[k - 1]!.target, CAMERA[k - 1]!.door]));
  const path = (id: Id, part: string) => `node:${id}/transform/${part}` as const;
  doc.animation = {
    start: 0,
    end: 300,
    fps: 30,
    tracks: {
      [trackId(path(camera, "position"))]: { path: path(camera, "position"), keys: keys.map((c) => ({ t: c.frame, v: at(...(c.pos as [number, number, number])) })) },
      [trackId(path(camera, "rotation"))]: { path: path(camera, "rotation"), keys: keys.map((c) => ({ t: c.frame, v: aim(new THREE.Vector3(...c.pos), new THREE.Vector3(...c.target)) })) },
      ...(hinge && { [trackId(path(hinge, "rotation"))]: { path: path(hinge, "rotation"), keys: keys.map((c) => ({ t: c.frame, v: yaw(c.door) })) } }),
    },
  } as SceneDocument["animation"];

  // The light: warm, behind the doorway and low, facing the camera, so it comes through the opening and lies on the water as a
  // streak; a faint cool fill from the camera's side so the door's face reads.
  // A plane light shines down its own −Z, as a camera looks.
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  add("Doorway Light", { kind: "light", type: "planeLight", params: { ...lightDefaults("planeLight"), color: "#ffb36b", intensity: 60, width: 0.7, length: 1.6, invisible: true } }, { position: at(0.05, 0.8, 1.0), rotation: aim(v(0.05, 0.8, 1.0), v(0.2, -2.0, 0)) }, { wireColor: "#f0d870" });
  add("Fill", { kind: "light", type: "planeLight", params: { ...lightDefaults("planeLight"), color: "#c9c2b8", intensity: 2.5, width: 2, length: 2, invisible: true } }, { position: at(-1.6, -3.2, 2.2), rotation: aim(v(-1.6, -3.2, 2.2), v(0, 0, 1)) }, { wireColor: "#f0d870" });

  doc.renderSettings = { width: 540, height: 676, passes: 64, maxDepth: 8, time: "single", rangeStart: 0, rangeEnd: 300, every: 1, camera } as SceneDocument["renderSettings"];
  return doc;
}
