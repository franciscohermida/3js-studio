// The Dust object: a box of air (or the camera's view) full of motes, whose settings say how many, how large and how
// they move, and whose motes are made from them, exactly, for any frame (dust/motes.ts). Its space is its own: millimetres for
// its settings, Max's axes, the motes drifting in it. It draws itself as one mesh of real motes (cook.ts), which the views and every
// render take as they take any mesh.
import { metresPerUnit, type Params, type PrimitiveParameter, type PrimitiveSpec, type Value } from "@3js-studio/scene";
import * as THREE from "three";

import { type DustSettings, FILM } from "../dust/settings.ts";

export const TYPE = "dust";

type Setting = PrimitiveParameter & { rollout: string };
const n = (rollout: string, name: string, label: string, def: number, hint: string, more: Partial<PrimitiveParameter> = {}): Setting => ({ name, label, kind: "number", default: def, hint, rollout, ...more });

/** Every setting, by rollout. */
export const SETTINGS: Setting[] = [
  { name: "fill", label: "Fill", kind: "choice", default: "box", choices: ["box", "view"], hint: "What the motes fill: its own box, or the camera's view between View From and View To", rollout: "Dust" },
  { name: "camera", label: "Camera", kind: "text", default: "", hint: "The camera whose view it fills, and whose lens the large ones by the lens hang before ({ node: id }). Empty: Render Setup's", rollout: "Dust" },
  n("Dust", "box_width", "Box Width", 1000, "The box's size along its X, mm", { min: 1 }),
  n("Dust", "box_length", "Box Length", 1000, "Along its Y, mm", { min: 1 }),
  n("Dust", "box_height", "Box Height", 1000, "Along its Z, mm", { min: 1 }),
  n("Dust", "view_from", "View From", FILM.view_from, "Fill View: from this far along the lens's aim, mm", { min: 1 }),
  n("Dust", "view_to", "View To", FILM.view_to, "To this far, mm", { min: 1 }),
  n("Dust", "margin", "Margin", FILM.margin, "How much wider than the frame the view is filled, so motes drift in from outside it", { min: 1 }),
  { name: "lens_connect", label: "Join To Lens", kind: "boolean", default: true, hint: "boa-ray joins motes straight to the camera's lens, where the camera alone finds them least (those far out of focus), so the dust converges sooner: the same image, less noise for the time", rollout: "Dust" },
  n("Dust", "seed", "Seed", FILM.seed, "Another handful of dust", { kind: "integer", min: 0 }),
  n("Dust", "start", "Start Frame", FILM.start, "The frame its time begins at: the motes are where they were made, and drift from there", { kind: "integer" }),
  n("Dust", "pace", "Pace", FILM.pace, "How fast its time runs: 1 is real time", { min: 0 }),
  n("Motes", "per_litre", "Per Litre", FILM.per_litre, "How many motes a litre, before the drifts thin them", { min: 0 }),
  n("Motes", "clumps", "Clumps", FILM.clumps, "How uneven: drifts of motes with empty air between", { min: 0 }),
  n("Motes", "clump_size", "Clump Size", FILM.clump_size, "The drifts' size, mm", { min: 1 }),
  n("Motes", "size", "Size", FILM.size, "The middle mote's width, mm: most are far under a pixel", { min: 0.001 }),
  n("Motes", "size_spread", "Size Spread", FILM.size_spread, "How unlike each other their sizes are (a lognormal spread)", { min: 0 }),
  n("Motes", "size_most", "Largest", FILM.size_most, "The widest any mote gets, mm", { min: 0.001 }),
  n("Motes", "flakes", "Flakes", FILM.flakes, "The share that are flat flakes, which turn and glint when a lamp and the lens meet across their face", { min: 0, max: 1 }),
  n("Motes", "turn", "Turn", FILM.turn, "How fast flakes turn, radians a second", { min: 0 }),
  n("Motes", "fibres", "Fibres", FILM.fibres, "The share that are bent threads of lint", { min: 0, max: 1 }),
  n("Motes", "near", "By The Lens", FILM.near, "How many large ones hang close before the lens (Fill View, or a camera picked)", { kind: "integer", min: 0 }),
  n("Motes", "near_from", "By The Lens From", FILM.near_from, "From this far from the lens, mm", { min: 1 }),
  n("Motes", "near_to", "By The Lens To", FILM.near_to, "To this far, mm", { min: 1 }),
  n("Motes", "near_size_min", "Their Size From", FILM.near_size[0], "Their width, from, mm", { min: 0.001 }),
  n("Motes", "near_size_max", "Their Size To", FILM.near_size[1], "To, mm", { min: 0.001 }),
  n("Air", "drift_x", "Drift X", FILM.drift[0], "The room's slow drift along its X, mm a second", {}),
  n("Air", "drift_y", "Drift Y", FILM.drift[1], "Along its Y", {}),
  n("Air", "drift_z", "Drift Z", FILM.drift[2], "Along its Z (up)", {}),
  n("Air", "air", "Eddies", FILM.air, "The slow eddies' speed, mm a second: motes near each other share them", { min: 0 }),
  n("Air", "air_size", "Eddy Size", FILM.air_size, "Their size, mm", { min: 1 }),
  n("Air", "wander", "Wander", FILM.wander, "Each mote's own small wandering, mm", { min: 0 }),
  n("Air", "settle", "Settle", FILM.settle, "How fast a mote of the middle size sinks, mm a second (heavier ones faster)", { min: 0 }),
];

export const SPEC: PrimitiveSpec = { type: TYPE, label: "Dust", steps: ["point"], parameters: SETTINGS.map(({ rollout: _r, ...p }) => p) };
export const ROLLOUTS = [...new Set(SETTINGS.map((s) => s.rollout))];

/** The motes' settings from the object's (the defaults for what the object doesn't set), at the scene's frame rate. */
export function settingsOf(p: Params, fps: number): DustSettings {
  const v = (name: string): number => {
    const x = p[name];
    return typeof x === "number" && Number.isFinite(x) ? x : (SETTINGS.find((s) => s.name === name)!.default as number);
  };
  return {
    ...FILM,
    seed: Math.round(v("seed")),
    per_litre: v("per_litre"),
    clumps: v("clumps"),
    clump_size: v("clump_size"),
    size: v("size"),
    size_spread: v("size_spread"),
    size_most: v("size_most"),
    flakes: v("flakes"),
    turn: v("turn"),
    fibres: v("fibres"),
    drift: [v("drift_x"), v("drift_y"), v("drift_z")],
    air: v("air"),
    air_size: v("air_size"),
    wander: v("wander"),
    settle: v("settle"),
    near: Math.round(v("near")),
    near_from: v("near_from"),
    near_to: v("near_to"),
    near_size: [v("near_size_min"), v("near_size_max")],
    pace: v("pace"),
    fps,
    start: Math.round(v("start")),
    fill: p.fill === "view" ? "view" : "box",
    view_from: v("view_from"),
    view_to: v("view_to"),
    margin: v("margin"),
    box: [v("box_width"), v("box_length"), v("box_height")],
  };
}

/** The settings by name, the defaults where not set (for the page tools). */
export const valuesOf = (p: Params): Record<string, Value> => Object.fromEntries(SPEC.parameters.map((q) => [q.name, (p[q.name] ?? q.default) as Value]));

/** Its icon: its box (Fill Box) or a cross (Fill View, where the camera says where it is), in the scene's units. */
export function icon(p: Params, size: { inches: (n: number) => number }): THREE.Vector3[] {
  const unit = size.inches(1) / 25.4;
  const s = settingsOf(p, 30);
  const out: THREE.Vector3[] = [];
  if (s.fill === "box") {
    const [w, l, h] = s.box.map((x) => (x / 2) * unit) as [number, number, number];
    const c = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new THREE.Vector3(x * w, y * l, z * h))));
    for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) if ([1, 2, 4].includes(a ^ b)) out.push(c[a]!, c[b]!);
  }
  // Three small crosses at its middle, as specks.
  const r = 15 * unit;
  for (const [x, y, z] of [[0, 0, 0], [2.5, 1, 1.5], [-2, -1.5, 2]] as const) {
    const o = new THREE.Vector3(x * r, y * r, z * r);
    out.push(o.clone().setX(o.x - r / 2), o.clone().setX(o.x + r / 2), o.clone().setY(o.y - r / 2), o.clone().setY(o.y + r / 2), o.clone().setZ(o.z - r / 2), o.clone().setZ(o.z + r / 2));
  }
  return out;
}

/** Metres in a scene unit. */
export const metres = metresPerUnit;
