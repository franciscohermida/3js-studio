// The Mist Simulator and the Mist Emitter: objects, as tyFlow's Zenith takes the scene's objects as its emitters, colliders and forces.
// The simulator is a box (its base centre at its pivot) holding the air and the steam: its size and cell are its settings, and the
// grid is that box. Its emitters are Mist Emitters in the scene (a soft patch of steam and warmth, on any level, turned any way, its
// steam scaled by a map if one is in its Emission Map slot); its solids any scene objects picked, still or animated; the one who
// walks follows the scene's footsteps; the wind is a direction and a speed. Each frame is written as OpenVDB into the project
// (`assets/mist/<its name>/steam.####.vdb`, its own space in metres) and the simulator renders the sequence itself, through the core's
// volume from a file (volumes/fileVolume.ts), as a Volume Grid does.
//
// `setupOf` turns the object and the scene into the solver's description (solver/setup.ts), in the world in Max's axes and metres.
import { type Id, metresPerUnit, type Params, type PrimitiveParameter, type PrimitiveSpec, type SceneDocument, type Value } from "@3js-studio/scene";
import * as THREE from "three";

import { dtOf } from "../solver/solver.ts";
import { type Emitter, fftSize, heightOf, type Setup, type Solid } from "../solver/setup.ts";
import { cacheFolder, FILM, FPS, walkRows } from "../settings.ts";
import { type ObjectMesh, solidOf } from "./solids.ts";
import { objectToWorld } from "./space.ts";

export const TYPE = "mistSimulator";
export const EMITTER = "mistEmitter";

const n = (name: string, label: string, def: number, hint: string, more: Partial<PrimitiveParameter> = {}): PrimitiveParameter => ({ name, label, kind: "number", default: def, hint, ...more });
const i = (name: string, label: string, def: number, hint: string, more: Partial<PrimitiveParameter> = {}): PrimitiveParameter => ({ name, label, kind: "integer", default: def, hint, ...more });

/** The default breeze as a direction and a speed. */
const BREEZE = { direction: (Math.atan2(FILM.breeze[1], FILM.breeze[0]) * 180) / Math.PI, speed: Math.hypot(...FILM.breeze) };

/** Its settings, by rollout (the panel's groups, PANEL). */
export const PARAMETERS: PrimitiveParameter[] = [
  // The box
  n("length", "Length", 4, "The box along its X, metres: the grid is this box, its cells rounded to a size the solver takes", { unit: "length", min: 0.1 }),
  n("width", "Width", 4, "The box along its Y, metres", { unit: "length", min: 0.1 }),
  n("height", "Height", 1.5, "How high the steam can rise above the box's base, metres: the air goes on 0.4 m above it, stilled toward its lid", { unit: "length", min: 0.1 }),
  n("cell", "Cell Size", 0.02, "The air's cell, metres: halving it is eight times the cells", { unit: "length", min: 0.004 }),
  n("voxel", "Output Voxel", 0.004, "The written frames' voxel, metres: the droplets are spread over these", { unit: "length", min: 0.001 }),
  // The scene
  { name: "solids", label: "Solids", kind: "text", default: "", hint: "The scene's objects the air goes round ([{ node: id }, …]), still or animated: a Box primitive as the box it is, any other object by its mesh" },
  { name: "emitters", label: "Emitters", kind: "text", default: "", hint: "The Mist Emitters it takes ([{ node: id }, …]); empty, every Mist Emitter in the scene" },
  // Frames
  i("startFrame", "Start Frame", 0, "The first frame written", { min: -100000, max: 100000 }),
  i("endFrame", "End Frame", 30, "The last frame written", { min: -100000, max: 100000 }),
  n("warmUp", "Warm-Up", 12, "Seconds of air before the start frame, so nothing is seen beginning", { min: 0, max: 60 }),
  i("fill", "Droplet Lead", FILM.fill, "Frames the droplets ride before the start frame, so the air is full of them", { min: 0, max: 2000 }),
  // Air
  n("pace", "Pace", FILM.pace, "How much of a second the air lives in a second of film (the film's 0.75)", { min: 0.05, max: 4 }),
  i("seed", "Seed", FILM.seed, "The air's and the emitters' chance", { min: 0, max: 100000 }),
  n("buoyancy", "Buoyancy", FILM.buoyancy, "How strongly warmth lifts: taller, faster wisps", { min: 0 }),
  n("stir", "Stir", FILM.stir, "Random pushes: more tears the wisps, less lets them roll", { min: 0 }),
  n("stir_size", "Stir Size", FILM.stir_size, "The pushes' size, metres", { min: 0.01 }),
  n("cooling", "Cooling", FILM.cooling, "How soon warmth goes", { min: 0 }),
  n("swirl", "Swirl", FILM.swirl, "Small eddies kept", { min: 0 }),
  n("smooth", "Smooth", FILM.smooth, "What is too fine for the grid", { min: 0 }),
  n("surface_drag", "Surface Drag", FILM.surface_drag, "The floor's hold on the air", { min: 0 }),
  n("windDirection", "Wind Direction", Math.round(BREEZE.direction * 1e4) / 1e4, "Where the wind blows toward, degrees from the world's +X about Z", { unit: "degrees", min: -360, max: 360 }),
  n("windSpeed", "Wind Speed", Math.round(BREEZE.speed * 1e6) / 1e6, "The wind's steady speed, m/s", { min: 0 }),
  n("gust", "Gust", FILM.gust, "The wind's wandering, m/s", { min: 0 }),
  n("spot_grain", "Steam Grain", FILM.spot_grain, "How finely the emitters' steam is broken up, metres", { min: 0.001 }),
  n("warm_grain", "Warmth Grain", FILM.warm_grain, "How broad their warm patches are, metres", { min: 0.001 }),
  // Edges: the box's open sides
  n("dampXlo", "Damping −X", 0.3, "How far in from the box's −X side the air is stilled, so air leaves it as an open side, metres", { min: 0.02 }),
  n("dampXhi", "Damping +X", 0.3, "The same at the +X side", { min: 0.02 }),
  n("dampYlo", "Damping −Y", 0.3, "The same at the −Y side", { min: 0.02 }),
  n("dampYhi", "Damping +Y", 0.3, "The same at the +Y side", { min: 0.02 }),
  n("fadeXlo", "Fade −X", 0.3, "How far in from the −X side the steam fades out, metres", { min: 0.001 }),
  n("fadeXhi", "Fade +X", 0.3, "The same at the +X side", { min: 0.001 }),
  n("fadeYlo", "Fade −Y", 0.3, "The same at the −Y side", { min: 0.001 }),
  n("fadeYhi", "Fade +Y", 0.3, "The same at the +Y side", { min: 0.001 }),
  // Droplets
  n("droplets", "Droplets", 40, "Millions of droplets : fewer is quicker and coarser; the steam's density stays", { min: 1, max: 80 }),
  n("life", "Life", FILM.life, "How long a droplet lasts, seconds", { min: 0.1 }),
  n("dry", "Dry", FILM.dry, "How much sooner droplets go in cool air (0 for smoke)", { min: 0 }),
  n("warm", "Warm", FILM.warm, "What counts as warm air", { min: 0.001 }),
  n("spread", "Spread", FILM.spread, "How far the sharp droplets wander", { min: 0 }),
  n("spread_soft", "Soft Spread", FILM.spread_soft, "How far the soft droplets wander", { min: 0 }),
  n("soft_share", "Soft Share", FILM.soft_share, "The share of soft droplets", { min: 0, max: 1 }),
  n("fine", "Fine Curls", FILM.fine, "The finest curls, smaller than the air's cells", { min: 0 }),
  n("fine_size", "Fine Size", FILM.fine_size, "Their size, metres", { min: 0.001 }),
  n("low", "Low Layer", FILM.low, "How much of the layer lying on the floor shows", { min: 0, max: 1 }),
  n("leave", "Leave", FILM.leave, "How high droplets are born above their emitter", { min: 0 }),
  // The one who walks: follows the scene's footsteps (Create > Helpers > Footsteps).
  n("walker", "Walker", 0.8, "How solid the one who walks is, as the air goes round them: 0.8 nearly as a body is, 0 nobody (with no footsteps in the scene, nobody walks)", { min: 0, max: 1 }),
  n("walker_radius", "Walker Radius", 0.16, "How wide they are, metres: an upright body nobody sees", { min: 0.02, max: 1 }),
  { name: "walkerStart", label: "Walker Start", kind: "text", default: "", hint: "Where they are before the first footstep: [seconds, x, y] rows in the world (Max's axes, metres); empty, a second before it, one step back along the walk" },
  // Rendering
  n("density", "Density", 8, "The frames' extinction times this (1 is what the droplets' own renderer used; the steam test showed it at 8)", { min: 0 }),
  { name: "color", label: "Color", kind: "color", default: "#ffffff", hint: "The light the steam scatters" },
  n("anisotropy", "Scatter Direction", 0.5, "Above 0 scatters forward, so steam lit from behind glows (real droplets throw light strongly forward)", { min: -0.99, max: 0.99 }),
  { name: "scatterGI", label: "Scatter GI", kind: "boolean", default: false, hint: "Light scatters on inside the steam: softer and slower. Off, it scatters once" },
];

export const SPEC: PrimitiveSpec = { type: TYPE, label: "Mist Simulator", steps: ["point"], parameters: PARAMETERS };

/** The Mist Emitter: a soft patch of steam and warmth, its core Length × Width (it reaches √6 of its half sizes), on its own level. */
export const EMITTER_PARAMETERS: PrimitiveParameter[] = [
  n("length", "Length", 0.4, "The patch's core along its X, metres (it reaches about 2.4 times as far, fading)", { unit: "length", min: 0.002 }),
  n("width", "Width", 0.4, "Its core along its Y, metres", { unit: "length", min: 0.002 }),
  n("steam", "Steam", 0.5, "How much steam (steam born per m² goes about with its square)", { min: 0 }),
  n("warmth", "Warmth", 0.5, "How much warmth: the wisps stand where the warm patches are", { min: 0 }),
  i("variation", "Variation", 0, "Which way it breathes: emitters with one variation breathe alike", { min: 0, max: 100000 }),
  { name: "emissionMap", label: "Emission Map", kind: "map", feeds: "density", default: "", hint: "A 3D map its steam is multiplied by at each place of the patch (a Noise in World XYZ breaks it up, drifting as its offset is keyed). No map: even" },
];
export const EMITTER_SPEC: PrimitiveSpec = { type: EMITTER, label: "Mist Emitter", steps: ["point"], parameters: EMITTER_PARAMETERS };

/** The panel's rollouts below the box and the scene, each its settings by name. */
export const PANEL: { title: string; names: string[]; closed?: boolean }[] = [
  { title: "Air", names: ["pace", "seed", "buoyancy", "stir", "stir_size", "cooling", "swirl", "smooth", "surface_drag", "windDirection", "windSpeed", "gust", "spot_grain", "warm_grain"], closed: true },
  { title: "Open Sides", names: ["dampXlo", "dampXhi", "dampYlo", "dampYhi", "fadeXlo", "fadeXhi", "fadeYlo", "fadeYhi"], closed: true },
  { title: "Droplets", names: ["droplets", "life", "dry", "warm", "spread", "spread_soft", "soft_share", "fine", "fine_size", "low", "leave"], closed: true },
  { title: "Walker", names: ["walker", "walker_radius"], closed: true },
  { title: "Rendering", names: ["density", "color", "anisotropy", "scatterGI"] },
];

const num = (p: Params, name: string, list = PARAMETERS) => {
  const v = p[name];
  return typeof v === "number" && Number.isFinite(v) ? v : (list.find((q) => q.name === name)!.default as number);
};
const isRows = (v: Value | undefined, width: number): boolean => Array.isArray(v) && v.length > 0 && v.every((r) => Array.isArray(r) && r.length === width);

export const pickedOf = (v: Value | undefined): Id | null => (v && typeof v === "object" && !Array.isArray(v) && typeof (v as { node?: unknown }).node === "string" ? ((v as { node: string }).node as Id) : null);
/** A list of picked objects ({ node } each). */
export const pickedList = (v: Value | undefined): Id[] => (Array.isArray(v) ? v.map((x) => pickedOf(x as Value)).filter((x): x is Id => !!x) : []);

const baseOf = (doc: SceneDocument, id: Id) => {
  const node = doc.nodes[id];
  return node?.object ? doc.objects[node.object]?.base : undefined;
};
const isType = (doc: SceneDocument, id: Id, type: string) => {
  const b = baseOf(doc, id);
  return b?.kind === "helper" && b.type === type;
};

/** The emitters a simulator takes: those picked, else every Mist Emitter in the scene. */
export function emittersOf(doc: SceneDocument, p: Params): Id[] {
  const picked = pickedList(p.emitters).filter((id) => isType(doc, id, EMITTER));
  return picked.length ? picked : Object.keys(doc.nodes).filter((id) => isType(doc, id, EMITTER));
}

/** The grid a simulator's box makes: cells along each side (sizes the transform takes), and the box as it comes out. */
export function gridOf(p: Params): { nx: number; ny: number; nz: number; kz: number; dx: number; length: number; width: number; height: number } {
  const dx = num(p, "cell");
  const nx = fftSize(Math.round(num(p, "length") / dx));
  const ny = fftSize(Math.round(num(p, "width") / dx));
  const { nz, kz } = heightOf(num(p, "height"), dx);
  return { nx, ny, nz, kz, dx, length: nx * dx, width: ny * dx, height: kz * dx };
}

/** A run's frames: the air's first (Warm-Up before the start), the droplets' first (Droplet Lead before it), the first and last written. */
export function framesOf(p: Params): { airFrom: number; dropFrom: number; from: number; to: number } {
  const from = Math.round(num(p, "startFrame"));
  const to = Math.max(from, Math.round(num(p, "endFrame")));
  const airFrom = from - Math.round(Math.max(0, num(p, "warmUp")) * FPS);
  return { airFrom, dropFrom: Math.max(from - Math.round(num(p, "fill")), airFrom), from, to };
}

export interface SceneInputs {
  /** An object's mesh in its own space, for solids that aren't Box primitives. */
  meshOf?: (id: Id) => ObjectMesh | null;
  /** The scene's footsteps in the world (Max's axes, metres): [seconds, x, y]. */
  steps?: [number, number, number][];
  /** An emitter's map over its patch at a frame (`size` × `size` values), where it has one. */
  mapOf?: (id: Id) => Emitter["map"] | undefined;
}

export interface SetupReading {
  setup: Setup;
  /** From the box's own coordinates to the simulator's space (the frames' files): its base centre at 0. */
  fileOffset: [number, number, number];
  notes: string[];
}

/** The solver's description of a simulator and what it takes from the scene. */
export function setupOf(doc: SceneDocument, simId: Id, p: Params, inputs: SceneInputs = {}): SetupReading {
  const m = metresPerUnit(doc);
  const frames = framesOf(p);
  const grid = gridOf(p);
  const { dx } = grid;
  const notes: string[] = [];
  const sim = objectToWorld(doc, simId, frames.airFrom, m);
  const origin = new THREE.Vector3().setFromMatrixPosition(sim);
  const xAxis = new THREE.Vector3().setFromMatrixColumn(sim, 0);
  const yaw = Math.atan2(xAxis.y, xAxis.x);
  const half = [grid.length / 2, grid.width / 2];
  const corner: [number, number, number] = [origin.x - Math.cos(yaw) * half[0]! + Math.sin(yaw) * half[1]!, origin.y - Math.sin(yaw) * half[0]! - Math.cos(yaw) * half[1]!, origin.z];
  const [Lx, Ly] = [grid.length, grid.width];
  const dt = dtOf(num(p, "pace"));

  const emitters: Emitter[] = emittersOf(doc, p).map((id) => {
    const e = (baseOf(doc, id) as { params: Params }).params;
    const w = objectToWorld(doc, id, frames.airFrom, m);
    const c = new THREE.Vector3().setFromMatrixPosition(w);
    const ex = new THREE.Vector3().setFromMatrixColumn(w, 0);
    const ey = new THREE.Vector3().setFromMatrixColumn(w, 1);
    return {
      x: c.x,
      y: c.y,
      z: c.z,
      hx: (num(e, "length", EMITTER_PARAMETERS) / 2) * ex.length(),
      hy: (num(e, "width", EMITTER_PARAMETERS) / 2) * ey.length(),
      yaw: (Math.atan2(ex.y, ex.x) * 180) / Math.PI,
      steam: num(e, "steam", EMITTER_PARAMETERS),
      warmth: num(e, "warmth", EMITTER_PARAMETERS),
      variation: Math.round(num(e, "variation", EMITTER_PARAMETERS)),
      ...(inputs.mapOf?.(id) && { map: inputs.mapOf(id) }),
    };
  });
  if (!emitters.length) notes.push("No Mist Emitters: nothing makes steam (Create > Geometry > Mist > Mist Emitter).");

  const solids: Solid[] = [];
  for (const id of pickedList(p.solids)) {
    const s = solidOf(doc, id, { airFrom: frames.airFrom, last: frames.to + 2, dt, metresPerUnit: m, cell: dx, meshOf: inputs.meshOf });
    if (s) solids.push(s);
    else notes.push(`${doc.nodes[id]?.name ?? "A solid"} has no shape the solver can take: left out.`);
  }

  const steps = inputs.steps ?? [];
  const walkerOn = num(p, "walker") > 0 && steps.length > 0;
  const starts = isRows(p.walkerStart, 3) ? (p.walkerStart as unknown as [number, number, number][]) : [];
  const dir = (num(p, "windDirection") * Math.PI) / 180;
  const speed = num(p, "windSpeed");
  const ramp = (lo: number, hi: number, L: number): [number, number, number, number] => [0, Math.max(lo, 1e-4), L, L - Math.max(hi, 1e-4)];
  const count = Math.max(4, Math.round(num(p, "droplets") * 1e6 / 4) * 4);
  const setup: Setup = {
    corner,
    yaw: (yaw * 180) / Math.PI,
    dx,
    nx: grid.nx,
    ny: grid.ny,
    top: num(p, "height"),
    dampX: ramp(num(p, "dampXlo"), num(p, "dampXhi"), Lx),
    dampY: ramp(num(p, "dampYlo"), num(p, "dampYhi"), Ly),
    steam: { kill: [0, Lx, 0, Ly], fadeX: ramp(num(p, "fadeXlo"), num(p, "fadeXhi"), Lx), fadeY: ramp(num(p, "fadeYlo"), num(p, "fadeYhi"), Ly) },
    ...frames,
    pace: num(p, "pace"),
    seed: Math.round(num(p, "seed")),
    emitters,
    grain: num(p, "spot_grain"),
    warmGrain: num(p, "warm_grain"),
    buoyancy: num(p, "buoyancy"),
    stir: num(p, "stir"),
    stirSize: num(p, "stir_size"),
    cooling: num(p, "cooling"),
    swirl: num(p, "swirl"),
    smooth: num(p, "smooth"),
    surfaceDrag: num(p, "surface_drag"),
    wind: [speed * Math.cos(dir), speed * Math.sin(dir)],
    gust: num(p, "gust"),
    solids,
    walker: walkerOn ? { rows: walkRows(steps, starts), strength: num(p, "walker"), radius: num(p, "walker_radius") } : null,
    droplets: {
      count,
      life: num(p, "life"),
      dry: num(p, "dry"),
      warm: num(p, "warm"),
      fine: num(p, "fine"),
      fineSize: num(p, "fine_size"),
      spread: num(p, "spread"),
      spreadSoft: num(p, "spread_soft"),
      softShare: num(p, "soft_share"),
      low: num(p, "low"),
      leave: num(p, "leave"),
    },
    voxel: { corner: [0, 0, 0], size: num(p, "voxel"), unit: 0.04 / count },
  };
  return { setup, fileOffset: [-Lx / 2, -Ly / 2, 0], notes };
}

/** The frames' path in the project, # for the frame. */
export const framesPath = (name: string) => `${cacheFolder(name)}/steam.####.vdb`;

const boxLines = (v: (x: number, y: number, z: number) => THREE.Vector3, lo: readonly number[], hi: readonly number[]) => {
  const c = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => v(k & 1 ? hi[0]! : lo[0]!, k & 2 ? hi[1]! : lo[1]!, k & 4 ? hi[2]! : lo[2]!));
  const out: THREE.Vector3[] = [];
  for (let k = 0; k < 8; k++) for (const bit of [1, 2, 4]) if (!(k & bit)) out.push(c[k]!, c[k | bit]!);
  return out;
};

/** The simulator's icon: its box (the grid as it comes out), in the scene's units. */
export function icon(p: Params, size: { inches: (n: number) => number }): THREE.Vector3[] {
  const unit = size.inches(1) / 0.0254;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x * unit, y * unit, z * unit);
  const g = gridOf(p);
  return boxLines(v, [-g.length / 2, -g.width / 2, 0], [g.length / 2, g.width / 2, g.height]);
}

/** The emitter's icon: its core, and dashes out to where its patch ends. */
export function emitterIcon(p: Params, size: { inches: (n: number) => number }): THREE.Vector3[] {
  const unit = size.inches(1) / 0.0254;
  const v = (x: number, y: number) => new THREE.Vector3(x * unit, y * unit, 0);
  const hx = num(p, "length", EMITTER_PARAMETERS) / 2;
  const hy = num(p, "width", EMITTER_PARAMETERS) / 2;
  const out: THREE.Vector3[] = [];
  const rect = (a: number, b: number) => {
    const c = [v(-a, -b), v(a, -b), v(a, b), v(-a, b)];
    for (let k = 0; k < 4; k++) out.push(c[k]!, c[(k + 1) % 4]!);
  };
  rect(hx, hy);
  const r = Math.sqrt(6);
  for (let k = 0; k < 16; k++) {
    const a0 = (k / 16) * Math.PI * 2;
    const a1 = ((k + 0.5) / 16) * Math.PI * 2;
    out.push(v(Math.cos(a0) * hx * r, Math.sin(a0) * hy * r), v(Math.cos(a1) * hx * r, Math.sin(a1) * hy * r));
  }
  // an arrow up: the way the steam leaves
  out.push(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, Math.max(hx, hy) * unit));
  return out;
}
