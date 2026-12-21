// The Water Surface: an object whose settings are the film's water (film/params.json's, by rollout), which
// draws itself as a mesh made for the camera, cooked for the frame shown (cook.ts). Its space is its own: metres, Max's axes, the
// water at Z 0, without an edge: footsteps anywhere in the scene press it (the core's Footstep objects), read in its space at the
// frame each lands, and its waves are worked out on grids that follow the camera (water/surfaceGpu.ts).
import { metresPerUnit, type Params, type PrimitiveParameter, type PrimitiveSpec, type Value } from "@3js-studio/scene";
import * as THREE from "three";

import { FILM, type WaterParams } from "../water/params.ts";

export const TYPE = "waterSurface";

type Setting = PrimitiveParameter & {
  /** Where in film/params.json it lives: keys, an index for a pair's member. */
  at: (string | number)[];
  rollout: string;
};

const get = (o: unknown, at: (string | number)[]): unknown => at.reduce<unknown>((v, k) => (v as Record<string | number, unknown> | undefined)?.[k], o);
const n = (rollout: string, at: (string | number)[], name: string, label: string, hint: string, more: Partial<PrimitiveParameter> = {}): Setting => ({
  name,
  label,
  kind: "number",
  default: get(FILM, at) as number,
  hint,
  at,
  rollout,
  ...more,
});
const rows = (rollout: string, at: (string | number)[], name: string, label: string, hint: string): Setting => ({ name, label, kind: "text", default: "", hint, at, rollout });

/** Every setting, by rollout, with its place in film/params.json. */
export const SETTINGS: Setting[] = [
  // The water and its area
  { name: "camera", label: "Camera", kind: "text", default: "", hint: "The camera the meshes are made for ({ node: id }): dense near its lens, coarse far off. Empty: Render Setup's (a render: the camera it renders through), else the active view's", at: [], rollout: "Water Surface" },
  { name: "spacing", label: "Render Spacing", kind: "number", default: 1, min: 1, max: 16, hint: "A render's mesh spacing times this (its finest is 2.5 mm near the lens): larger is lighter. Made when the render starts", at: [], rollout: "Water Surface" },
  { name: "view_spacing", label: "View Spacing", kind: "number", default: 4, min: 1, max: 16, hint: "The views' mesh spacing times this, drawn on the GPU where it is made: larger is lighter", at: [], rollout: "Water Surface" },
  { name: "grid_width", label: "Fine Grid Width", kind: "number", default: 4.096, min: 0.1, hint: "The steps' short waves are worked out on a grid this wide ahead of the camera, metres; their long ones on a wide grid 30 m across. A step's short waves fade before they reach its sides", at: [], rollout: "Water Surface" },
  { name: "grid_length", label: "Fine Grid Length", kind: "number", default: 6.144, min: 0.1, hint: "Its length along the camera's aim, from 0.65 m behind the point under the lens, metres", at: [], rollout: "Water Surface" },
  n("Water Surface", ["cell"], "cell", "Grid Cell", "The fine grid's cell, metres: its sides over this are rounded to lengths made of 2s and 3s (2048 × 3072 at 2 mm)", { min: 0.0005 }),
  n("Water Surface", ["margin"], "margin", "Edge Fade", "The fine grid's waves fade out over this much inside its sides, metres", { min: 0.001 }),
  n("Water Surface", ["depth"], "depth", "Depth", "The water's depth, metres: deep water lets long waves run faster", { min: 0.01 }),
  // Steps
  n("Steps", ["strength"], "strength", "Strength", "How hard every step presses (each footstep's own Strength times this)", { min: 0 }),
  n("Steps", ["foot_size"], "foot_size", "Foot Size", "The pads' size: larger gives broader, fewer rings", { min: 0.1 }),
  n("Steps", ["toe_out"], "toe_out", "Toe Out", "The feet's turn out from the walk, degrees", { unit: "degrees" }),
  n("Steps", ["variation"], "variation", "Variation", "How unlike each other steps are", { min: 0, max: 1 }),
  n("Steps", ["lift_after"], "lift_after", "Lift After", "Seconds from a pad's press to its lift", { min: 0 }),
  n("Steps", ["soft"], "soft", "Soft", "Softer pads: fewer fine ripples at the rim, metres", { min: 0 }),
  n("Steps", ["press"], "press", "Press", "A slower press: fewer fine ripples, seconds", { min: 0 }),
  n("Steps", ["edge"], "edge", "Pad Edge", "The pads' soft edge, metres", { min: 0 }),
  n("Steps", ["damping"], "damping", "Damping", "How soon the fine ripples die: 1 is clean water", { min: 0 }),
  n("Steps", ["fade"], "fade", "Fade", "How soon all rings die alike, a second", { min: 0 }),
  n("Steps", ["forget"], "forget", "Forget After", "Seconds after which a step's rings are let go", { min: 0.1 }),
  n("Steps", ["shutter"], "shutter", "Shutter", "Softens waves too fast to film: the shutter's share of a frame", { min: 0, max: 1 }),
  n("Steps", ["max_slope"], "max_slope", "Max Slope", "The steepest a fresh step may get", { min: 0.01 }),
  n("Steps", ["far_steps", "lens", 0], "far_lens_x", "Far Steps' Lens X", "Steps far from this point get larger and stronger, so they still read from a low lens: its X, metres", {}),
  n("Steps", ["far_steps", "lens", 1], "far_lens_y", "Far Steps' Lens Y", "Its Y", {}),
  n("Steps", ["far_steps", "from"], "far_from", "Far From", "How far from it the help begins, metres", { min: 0.01 }),
  n("Steps", ["far_steps", "size"], "far_size", "Far Size", "How much larger far steps get", { min: 0 }),
  n("Steps", ["far_steps", "strength"], "far_strength", "Far Strength", "How much stronger", { min: 0 }),
  // The idle water
  n("Idle Water", ["ambient", "slope"], "ambient_slope", "Steepness", "Faint long waves keep the water from being a mirror: their steepness (rms)", { min: 0 }),
  n("Idle Water", ["ambient", "wavelength"], "ambient_wavelength", "Wavelength", "Their main length, metres", { min: 0.01 }),
  n("Idle Water", ["ambient", "spread"], "ambient_spread", "Spread", "How widely their lengths spread about it", { min: 1.01 }),
  n("Idle Water", ["ambient", "tile"], "ambient_tile", "Tile", "The tile they repeat over, metres", { min: 0.5 }),
  n("Idle Water", ["ambient", "seed"], "ambient_seed", "Seed", "Their chance", { kind: "integer", min: 0 }),
  n("Idle Water", ["ambient", "wind"], "ambient_wind", "Wind", "Which way they favour, degrees", { unit: "degrees" }),
  // The breath of air
  n("Breath", ["breath", "slope"], "breath_slope", "Steepness", "Fine, low waves a breath of air leaves (rms): 0 is off", { min: 0 }),
  n("Breath", ["breath", "wavelengths", 0], "breath_shortest", "Shortest", "The shortest wave, metres", { min: 0.005 }),
  n("Breath", ["breath", "wavelengths", 1], "breath_longest", "Longest", "The longest, metres", { min: 0.005 }),
  n("Breath", ["breath", "tilt"], "breath_tilt", "Tilt", "Above 0 favours the fine ones", {}),
  n("Breath", ["breath", "wind"], "breath_wind", "Wind", "Where they travel, degrees (−90 toward −Y)", { unit: "degrees" }),
  n("Breath", ["breath", "along"], "breath_along", "Along", "How closely they keep to it", { min: 0 }),
  n("Breath", ["breath", "patch"], "breath_patch", "Patch", "The patches they come in: size, metres", { min: 0.05 }),
  n("Breath", ["breath", "cover", 0], "breath_cover0", "Cover From", "How much the patches cover: the field's value where they begin", {}),
  n("Breath", ["breath", "cover", 1], "breath_cover1", "Cover To", "Where they are full", {}),
  n("Breath", ["breath", "calm"], "breath_calm", "Calm", "The level between the patches", { min: 0, max: 1 }),
  n("Breath", ["breath", "drift"], "breath_drift", "Drift", "How fast the patches move with the air, m/s", {}),
  n("Breath", ["breath", "change"], "breath_change", "Change", "Seconds for the patches to change", { min: 0.1 }),
  n("Breath", ["breath", "rings"], "breath_rings", "Give Way", "The ring steepness at which the breath halves: lower leaves rings clearer", { min: 0.001 }),
  rows("Breath", ["breath", "rise"], "breath_rise", "Rise", "The level over time, [[seconds, level], …]: the air comes up as the door opens; empty, the default"),
  n("Breath", ["breath", "bend"], "breath_bend", "Bend", "How far the crests curve round the door: 0 off, 1 all the way", { min: 0, max: 1 }),
  n("Breath", ["breath", "bend_radius"], "breath_bend_radius", "Bend Radius", "How far from the door the curve reaches, metres", { min: 0.01 }),
  n("Breath", ["breath", "bend_centre", 0], "breath_bend_x", "Bend Centre X", "The point they curve round (the door's foot), metres", {}),
  n("Breath", ["breath", "bend_centre", 1], "breath_bend_y", "Bend Centre Y", "Its Y", {}),
  n("Breath", ["breath", "seed"], "breath_seed", "Seed", "Their chance", { kind: "integer", min: 0 }),
  n("Breath", ["breath", "tiles", 0], "breath_tile0", "Tile", "The first tile they repeat over, metres", { min: 0.5 }),
  n("Breath", ["breath", "tiles", 1], "breath_tile1", "Second Tile", "The second, turned, so no repeat shows", { min: 0.5 }),
  n("Breath", ["breath", "turn"], "breath_turn", "Second Turn", "How far the second tile is turned, degrees", { unit: "degrees" }),
  // The draught of the opening door
  n("Draught", ["breath", "draught", "gain"], "draught_gain", "Gain", "As a door opens it pushes air, and for a moment the breath near it is livelier, a soft swell passing outward: how much (0, the default, is off)", { min: 0 }),
  { name: "draught_door", label: "Door", kind: "text", default: "", hint: "The door whose turn about Z pushes the air ({ node: id }): its speed by frame drives the swell", at: [], rollout: "Draught" },
  n("Draught", ["breath", "draught", "centre", 0], "draught_x", "From X", "Where the swell starts (the door's foot), metres in the water's space", {}),
  n("Draught", ["breath", "draught", "centre", 1], "draught_y", "From Y", "Its Y", {}),
  n("Draught", ["breath", "draught", "pace"], "draught_pace", "Pace", "How fast it passes outward, m/s", { min: 0 }),
  n("Draught", ["breath", "draught", "lasts"], "draught_lasts", "Lasts", "Seconds each push lasts", { min: 0.01 }),
  n("Draught", ["breath", "draught", "from"], "draught_from", "From Frame", "The frame it may start", { kind: "integer" }),
  n("Draught", ["breath", "draught", "calm"], "draught_calm", "Calm By", "The frame by which nothing of it is left", { kind: "integer" }),
  n("Draught", ["breath", "draught", "settles"], "draught_settles", "Settles Over", "Frames it takes to fade out before then", { kind: "integer", min: 1 }),
  n("Breath", ["breath", "mesh", "to"], "breath_mesh_to", "Fine Mesh To", "With the breath on the mesh is fine out to here, metres from the lens", { min: 1 }),
  // The mesh
  n("Mesh", ["mesh", "rows"], "mesh_rows", "Rows", "Rings' spacing in the frame's pixels where the camera sees the water", { min: 0.1 }),
  n("Mesh", ["mesh", "columns"], "mesh_columns", "Columns", "Spokes' spacing, in film pixels", { min: 0.1 }),
  n("Mesh", ["mesh", "fov"], "mesh_fov", "Fan", "The fine fan's width round the camera's aim, degrees", { unit: "degrees", min: 1, max: 179 }),
  n("Mesh", ["mesh", "near"], "mesh_near", "Near", "The first ring, metres from the point under the lens", { min: 0.001 }),
  n("Mesh", ["mesh", "waves_to"], "mesh_waves_to", "Waves To", "Fine rings out to here, metres", { min: 0.1 }),
  n("Mesh", ["mesh", "split"], "mesh_split", "Split", "Where the fan's spokes give way to the far ones, metres", { min: 0.1 }),
  n("Mesh", ["mesh", "far"], "mesh_far", "Far", "The last ring: the water's reach, metres", { min: 1 }),
  n("Mesh", ["mesh", "average"], "mesh_average", "Average", "Samples along each vertex's sight line, so what is too fine to mesh blurs instead of crawling", { kind: "integer", min: 1, max: 8 }),
  n("Mesh", ["mesh", "flat", 0], "mesh_flat0", "Flat From", "Past here only the normals carry the waves (seen edge on, height leaves a comb), metres", { min: 0 }),
  n("Mesh", ["mesh", "flat", 1], "mesh_flat1", "Flat To", "Where height is gone", { min: 0 }),
  rows("Mesh", ["mesh", "path"], "mesh_path", "Fine Toward", "Keeps the far spokes fine toward the door: [[x from, x to], y], metres; empty, the default"),
  rows("Mesh", ["mesh", "cell"], "mesh_cell", "Cells", "The finest spacing by distance from the lens, [[metres, spacing], …]; empty, the default"),
];

export const SPEC: PrimitiveSpec = { type: TYPE, label: "Water Surface", steps: ["point"], parameters: SETTINGS.map(({ at: _at, rollout: _r, ...p }) => p) };

/** The rollouts, in order. */
export const ROLLOUTS = [...new Set(SETTINGS.map((s) => s.rollout))];

/** The film's settings with the object's on top: what the cook reads. */
export function paramsOf(p: Params): WaterParams {
  const out = structuredClone(FILM);
  for (const s of SETTINGS) {
    if (!s.at.length) continue;
    const v = p[s.name];
    const fine = s.kind === "text" ? Array.isArray(v) && v.length > 0 : typeof v === "number" && Number.isFinite(v);
    if (!fine) continue;
    const parent = get(out, s.at.slice(0, -1)) as Record<string | number, unknown>;
    parent[s.at.at(-1)!] = structuredClone(v);
  }
  // The fine grid's size: where it lies follows the camera (water/surfaceGpu.ts). A grid whose sides aren't made of 2s and 3s
  // can't be transformed: each side rounded to the nearest that is.
  const smooth = (n: number) => {
    let best = 2;
    for (let a = 1; a <= 2 ** 16; a *= 2) for (let b = a; b <= 2 ** 16; b *= 3) if (Math.abs(b - n) < Math.abs(best - n)) best = b;
    return best;
  };
  const size = (name: string, film: number) => (typeof p[name] === "number" && Number.isFinite(p[name]) && (p[name] as number) > 0 ? (p[name] as number) : film);
  const nx = smooth(Math.round(size("grid_width", FILM.domain[1] - FILM.domain[0]) / out.cell));
  const ny = smooth(Math.round(size("grid_length", FILM.domain[3] - FILM.domain[2]) / out.cell));
  out.domain = [0, nx * out.cell, 0, ny * out.cell];
  return out;
}

/** The settings by name, the film's where not set (for the page tools). */
export const settingsOf = (p: Params): Record<string, Value> => Object.fromEntries(SPEC.parameters.map((q) => [q.name, (p[q.name] ?? q.default) as Value]));

/** Its icon: the water has no edge, so a metre's square about its origin, and a cross at the origin, in the scene's units. */
export function icon(_p: Params, size: { inches: (n: number) => number }): THREE.Vector3[] {
  const unit = size.inches(1) / 0.0254;
  const [x0, x1, y0, y1] = [-0.5, 0.5, -0.5, 0.5];
  const v = (x: number, y: number) => new THREE.Vector3(x * unit, y * unit, 0);
  const c = [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
  const out: THREE.Vector3[] = [];
  for (let k = 0; k < 4; k++) out.push(c[k]!, c[(k + 1) % 4]!);
  // A cross at its origin, a hand's width.
  out.push(v(-0.1, 0), v(0.1, 0), v(0, -0.1), v(0, 0.1));
  return out;
}

/** Metres in a scene unit. */
export const metres = metresPerUnit;
