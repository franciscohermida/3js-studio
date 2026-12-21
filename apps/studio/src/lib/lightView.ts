// How a light (or a camera) shows in the views: its icon as lines in its colour (a rectangle and an arrow for a
// Plane, a cone for a Spot, three rings for a Sphere...), an invisible shape a click picks it by,
// and a three.js light that lights the shaded views (a preview: RectAreaLight, PointLight, SpotLight,
// DirectionalLight; boa-ray renders the real thing). Everything is in Max's object space (Z up), where
// area, spot and direct lights shine down −Z. Lengths are in the scene's unit: three's physical
// lights fall off with distance in those units, so intensities in boa-ray's metres are scaled to match, and icons keep the
// size Max draws them at, in inches whatever the unit.
import { defaultsOf, inUse, specOf } from "@3js-studio/materials";
import { cameraFov, type DirectCone, directCone, type Id, type MapRecord, type Params, wiredId } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { RectAreaLightTexturesLib } from "three/addons/lights/RectAreaLightTexturesLib.js";
import { float, length, positionWorld, smoothstep, step, uniform, vec2, vec4 } from "three/tsl";
import { type Node, RectAreaLightNode } from "three/webgpu";

import { boxLines, drawFileVolume, forgetVolumeVisual, registerVolumeSource, volumeOf } from "./volumes/fileVolume.ts";

// WebGPU's area lights read these tables; without them any RectAreaLight, a .max file's too, turns what
// it lights black. Once, for the whole page.
RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

/** Metres in a scene unit, for the light being built (lightVisual sets it): candela over metres² become candela over units². */
let metres = 0.0254;
/** A size Max draws in inches, in the scene's units. */
const inches = (n: number) => (n * 0.0254) / metres;

const num = (p: Record<string, unknown>, name: string, d: number) => (typeof p[name] === "number" ? (p[name] as number) : d);
const flag = (p: Params, name: string, d: boolean) => (typeof p[name] === "boolean" ? (p[name] as boolean) : d);

function circle(r: number, plane: "xy" | "xz" | "yz", z = 0, segments = 48, from = 0, to = Math.PI * 2): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let k = 0; k < segments; k++) {
    const [a, b] = [from + ((to - from) * k) / segments, from + ((to - from) * (k + 1)) / segments];
    const point = (t: number) => {
      const [u, v] = [Math.cos(t) * r, Math.sin(t) * r];
      return plane === "xy" ? new THREE.Vector3(u, v, z) : plane === "xz" ? new THREE.Vector3(u, z, v) : new THREE.Vector3(z, u, v);
    };
    out.push(point(a), point(b));
  }
  return out;
}

/** A Direct light's cone across, at a height: a circle or a rectangle of these half-sizes. */
function outline(shape: DirectCone["shape"], [x, y]: [number, number], z: number): THREE.Vector3[] {
  if (shape === "circle") return circle(x, "xy", z);
  const c = [new THREE.Vector3(-x, -y, z), new THREE.Vector3(x, -y, z), new THREE.Vector3(x, y, z), new THREE.Vector3(-x, y, z)];
  return c.flatMap((v, k) => [v, c[(k + 1) % 4]!]);
}

/** An arrow down −Z from the origin. */
function arrow(length: number): THREE.Vector3[] {
  const tip = new THREE.Vector3(0, 0, -length);
  const h = length * 0.15;
  return [new THREE.Vector3(), tip, tip, new THREE.Vector3(h, 0, -length + h * 1.5), tip, new THREE.Vector3(-h, 0, -length + h * 1.5), tip, new THREE.Vector3(0, h, -length + h * 1.5), tip, new THREE.Vector3(0, -h, -length + h * 1.5)];
}

function iconPoints(type: string, p: Params): THREE.Vector3[] {
  switch (type) {
    case "planeLight": {
      const [w, l] = [num(p, "width", 0) / 2, num(p, "length", 0) / 2];
      const c = [new THREE.Vector3(-w, -l, 0), new THREE.Vector3(w, -l, 0), new THREE.Vector3(w, l, 0), new THREE.Vector3(-w, l, 0)];
      return [c[0]!, c[1]!, c[1]!, c[2]!, c[2]!, c[3]!, c[3]!, c[0]!, c[0]!, c[2]!, c[1]!, c[3]!, ...arrow(Math.max(Math.max(w, l), inches(4)))];
    }
    case "discLight": {
      const r = num(p, "radius", 0);
      return [...circle(r, "xy"), ...arrow(Math.max(r, inches(4)))];
    }
    case "sphereLight": {
      const r = num(p, "radius", 0);
      return [...circle(r, "xy"), ...circle(r, "xz"), ...circle(r, "yz")];
    }
    case "domeLight": {
      const r = inches(12);
      return [...circle(r, "xy"), ...circle(r, "xz", 0, 24, 0, Math.PI), ...circle(r, "yz", 0, 24, 0, Math.PI), ...circle(r * 0.6, "xy", r * 0.8)];
    }
    case "dummy":
    case "target": {
      const r = num(p, "size", 4) / 2;
      const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? r : -r, i & 2 ? r : -r, i & 4 ? r : -r));
      const out: THREE.Vector3[] = [];
      for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push(c[i]!, c[i | bit]!);
      return out;
    }
    // A Volume Grid draws its file's box (drawFileVolume), as it comes in; with no file yet, a cross at its pivot to pick it by.
    case "volumeGrid":
      return typeof p.file === "string" && p.file.trim() ? [] : boxLines(null, inches(10));
    case "fogVolume": {
      // Max's BoxGizmo / SphereGizmo: a box on its base, or a sphere about its pivot.
      if (p.shape === "sphere") {
        const r = num(p, "radius", 0);
        return [...circle(r, "xy"), ...circle(r, "xz"), ...circle(r, "yz")];
      }
      const [w, l, h] = [num(p, "width", 0) / 2, num(p, "length", 0) / 2, num(p, "height", 0)];
      const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? w : -w, i & 2 ? l : -l, i & 4 ? h : 0));
      const out: THREE.Vector3[] = [];
      for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push(c[i]!, c[i | bit]!);
      return out;
    }
    case "grid": {
      // Max's Grid: its extent, and a line every Grid Spacing across it.
      const [w, l, s] = [num(p, "width", 0) / 2, num(p, "length", 0) / 2, num(p, "spacing", 0)];
      const out: THREE.Vector3[] = [];
      // At most about 200 lines a side, whatever the spacing.
      const step = Math.max(s > 0 ? s : Math.max(w, l) / 5 || 1, Math.max(w, l) / 100);
      for (let x = -Math.floor(w / step) * step; x <= w + 1e-9; x += step) out.push(new THREE.Vector3(x, -l, 0), new THREE.Vector3(x, l, 0));
      for (let y = -Math.floor(l / step) * step; y <= l + 1e-9; y += step) out.push(new THREE.Vector3(-w, y, 0), new THREE.Vector3(w, y, 0));
      out.push(new THREE.Vector3(-w, -l, 0), new THREE.Vector3(w, -l, 0), new THREE.Vector3(w, -l, 0), new THREE.Vector3(w, l, 0), new THREE.Vector3(w, l, 0), new THREE.Vector3(-w, l, 0), new THREE.Vector3(-w, l, 0), new THREE.Vector3(-w, -l, 0));
      return out;
    }
    case "footstep": {
      // A sole of a real foot's size (26 cm), toes along +X, its arch on the inner side, and a line on to where it points.
      const m = (v: number) => inches(v / 0.0254);
      const side = p.foot === "right" ? 1 : -1;
      const sole: [number, number][] = [[-0.13, 0], [-0.12, 0.03], [-0.09, 0.042], [-0.03, 0.03], [0.04, 0.048], [0.1, 0.048], [0.13, 0.028], [0.135, 0], [0.12, -0.03], [0.07, -0.05], [0, -0.045], [-0.09, -0.045], [-0.12, -0.03]];
      const at = ([x, y]: [number, number]) => new THREE.Vector3(m(x), m(y * side), 0);
      const out: THREE.Vector3[] = [];
      sole.forEach((q, k) => out.push(at(q), at(sole[(k + 1) % sole.length]!)));
      out.push(at([0, 0]), at([0.2, 0]), at([0.2, 0]), at([0.17, 0.02]), at([0.2, 0]), at([0.17, -0.02]));
      return out;
    }
    case "point": {
      const r = num(p, "size", 10) / 2;
      return [new THREE.Vector3(-r, 0, 0), new THREE.Vector3(r, 0, 0), new THREE.Vector3(0, -r, 0), new THREE.Vector3(0, r, 0), new THREE.Vector3(0, 0, -r), new THREE.Vector3(0, 0, r)];
    }
    case "iesLight":
    case "omniLight": {
      const r = inches(5);
      const ax = [new THREE.Vector3(r, 0, 0), new THREE.Vector3(-r, 0, 0), new THREE.Vector3(0, r, 0), new THREE.Vector3(0, -r, 0), new THREE.Vector3(0, 0, r), new THREE.Vector3(0, 0, -r)];
      const out: THREE.Vector3[] = [];
      // An octahedron, as Max draws an Omni.
      for (const a of ax.slice(0, 4)) out.push(a, ax[4]!, a, ax[5]!);
      out.push(ax[0]!, ax[2]!, ax[2]!, ax[1]!, ax[1]!, ax[3]!, ax[3]!, ax[0]!);
      return out;
    }
    case "spotLight": {
      const length = inches(40);
      const out: THREE.Vector3[] = [...arrow(inches(8))];
      for (const [name, d] of [["hotspot", 43], ["falloff", 45]] as const) {
        const r = Math.tan(THREE.MathUtils.degToRad(Math.min(num(p, name, d), 170)) / 2) * length;
        out.push(...circle(r, "xy", -length));
        if (name === "falloff") for (const t of [0, 0.25, 0.5, 0.75]) out.push(new THREE.Vector3(), new THREE.Vector3(Math.cos(t * Math.PI * 2) * r, Math.sin(t * Math.PI * 2) * r, -length));
      }
      return out;
    }
    case "physicalCamera": {
      // A body behind the lens and the frustum out to the target (or a short way); the Target object draws itself.
      const box = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) => {
        const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(cx + (i & 1 ? hx : -hx), cy + (i & 2 ? hy : -hy), cz + (i & 4 ? hz : -hz)));
        const out: THREE.Vector3[] = [];
        for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push(c[i]!, c[i | bit]!);
        return out;
      };
      const targeted = flag(p, "targeted", true);
      const d = targeted ? Math.max(num(p, "targetDistance", 100), inches(1)) : inches(20);
      const half = Math.tan((cameraFov(p) * Math.PI) / 360) * d;
      const h = half * 0.75;
      const corners = [new THREE.Vector3(-half, -h, -d), new THREE.Vector3(half, -h, -d), new THREE.Vector3(half, h, -d), new THREE.Vector3(-half, h, -d)];
      const out = [...box(0, 0, inches(5), inches(3), inches(4), inches(5))];
      for (const [k, c] of corners.entries()) out.push(new THREE.Vector3(), c, c, corners[(k + 1) % 4]!);
      // No box of its own at the Target Distance: a targeted camera's Target object marks it, and two boxes there drifted
      // apart while the camera was dragged.
      return out;
    }
    case "sunLight":
    case "directLight": {
      const cone = type === "directLight" ? directCone(p) : null;
      if (cone) {
        // Its shaft, as Max draws a selected light's cone: Hotspot and Falloff across, at the light and a way down, joined along Falloff.
        const z = -inches(60);
        const out = [...arrow(inches(30))];
        for (const half of [cone.hot, cone.fall]) for (const at of [0, z]) out.push(...outline(cone.shape, half, at));
        const [x, y] = cone.fall;
        const edge = cone.shape === "circle" ? [[x, 0], [-x, 0], [0, y], [0, -y]] : [[x, y], [-x, y], [-x, -y], [x, -y]];
        for (const [a, b] of edge) out.push(new THREE.Vector3(a, b, 0), new THREE.Vector3(a, b, z));
        return out;
      }
      const r = inches(type === "sunLight" ? 14 : 8);
      const out = [...circle(r, "xy")];
      for (const t of [0, 0.25, 0.5, 0.75]) {
        const a = new THREE.Vector3(Math.cos(t * Math.PI * 2) * r, Math.sin(t * Math.PI * 2) * r, 0);
        out.push(a, a.clone().setZ(-inches(30)));
      }
      return [...out, ...arrow(inches(30))];
    }
  }
  return addedIcons.get(type)?.(p, { inches }) ?? [];
}

/** The icons of helpers a plugin adds: lines in the object's own space (Max's axes), as pairs. */
const addedIcons = new Map<string, (params: Params, size: { inches: (n: number) => number }) => THREE.Vector3[]>();
/** Draws a helper type a plugin adds, as lines; picked by them (`wire`) or by an unseen box round them. */
export function registerHelperIcon(type: string, draw: (params: Params, size: { inches: (n: number) => number }) => THREE.Vector3[], { wire = true } = {}): void {
  addedIcons.set(type, draw);
  if (wire) WIRE_PICKED.add(type);
}

/**
 * Helpers drawn as a cage or a cross, picked by their lines as Max picks them: a click elsewhere goes through to what is
 * inside or behind (a big Dummy round a scene had a ball at its centre that took the clicks meant for what it held).
 */
// Picked by their wire: a Fog Volume holds objects, which a click inside it picks.
const WIRE_PICKED = new Set(["dummy", "point", "target", "fogVolume", "volumeGrid", "grid"]);

/** The shape a click picks the light by: its surface for area lights, a small ball for the rest. */
function pickGeometry(type: string, p: Params): THREE.BufferGeometry {
  if (type === "planeLight") return new THREE.PlaneGeometry(Math.max(num(p, "width", 0), inches(1)), Math.max(num(p, "length", 0), inches(1)));
  if (type === "discLight") return new THREE.CircleGeometry(Math.max(num(p, "radius", 0), inches(0.5)), 32);
  if (type === "sphereLight") return new THREE.SphereGeometry(Math.max(num(p, "radius", 0), inches(0.5)), 16, 12);
  if (type === "physicalCamera") return new THREE.BoxGeometry(inches(6), inches(8), inches(10)).translate(0, 0, inches(5));
  return new THREE.SphereGeometry(inches(type === "domeLight" ? 12 : 6), 12, 8);
}

/**
 * What an area light stands for, for the tracers (`userData.area` on its preview light): its shape, its radius (a
 * disc's, a sphere's; scene units), its radiance (a sphere's preview is a point light in candela), and whether it is
 * Invisible (seen by no camera ray, as V-Ray's `invisible`).
 */
export interface LightArea {
  shape: "plane" | "disc" | "sphere";
  radius: number;
  radiance: number;
  invisible: boolean;
}
function areaOf(type: string, p: Params): LightArea {
  return {
    shape: type === "discLight" ? "disc" : type === "sphereLight" ? "sphere" : "plane",
    radius: num(p, "radius", 0),
    radiance: num(p, "intensity", 1),
    invisible: flag(p, "invisible", false),
  };
}

/** A Fog Volume's fog, for the tracers: its shape and size (scene units, the box on its base), colour, and extinction a unit. */
export interface FogVolume {
  shape: "box" | "sphere";
  width: number;
  length: number;
  height: number;
  radius: number;
  color: string;
  extinction: number;
  anisotropy: number;
  /** Whether light scatters more than once in it. */
  scatterGI: boolean;
  /**
   * Its Density Map as the renderers read it (`densityOf`): the density is multiplied by the map's mono value at each point
   * (V-Ray's ColorTextureToMono, the mean of its colour). Null for even fog.
   */
  density: DensityMap | null;
  /** A Density Map the renderers can't draw (`densityOf`'s problem: a map it doesn't read, or one on the UVs): its name and type, shown as even fog and said so. */
  unsupported: { name: string; type: string } | null;
}

/** The maps a density reads, as V-Ray names them: boa-ray reads these in a fog, on the CPU and the GPU. */
const DENSITY_MAPS: Record<string, { vray: string; dimensions: 2 | 3 }> = {
  noise: { vray: "TexNoiseMax", dimensions: 3 },
  smoke: { vray: "TexSmoke", dimensions: 3 },
  cellular: { vray: "TexCellular", dimensions: 3 },
  gradient: { vray: "TexGradient", dimensions: 2 },
  gradientRamp: { vray: "TexGradRamp", dimensions: 2 },
};
const READ = "Noise, Smoke, Cellular, Gradient and Gradient Ramp";

/**
 * A map in a density as the renderers read it: its type, every setting (its defaults where the record leaves one out),
 * whether it reads the world's space or the fog's own (Max's axes), and the maps wired into its colours, read the same way.
 */
export interface DensityMap {
  id: Id;
  type: string;
  params: Params;
  space: "world" | "object";
  inputs: Record<string, DensityMap>;
}

/** The map in a Fog Volume's Density Map slot, if it names one the scene has. */
export function densityMapOf(p: Params, maps: Record<Id, MapRecord> | undefined): MapRecord | null {
  return typeof p.densityMap === "string" && p.densityMap ? (maps?.[p.densityMap] ?? null) : null;
}

/** A Fog Volume's Density Map and every map wired below it: what its drawing and its renders change with. */
export function densityMapsOf(p: Params, maps: Record<Id, MapRecord> | undefined): MapRecord[] {
  const out: MapRecord[] = [];
  const walk = (map: MapRecord | null | undefined, depth: number) => {
    if (!map || depth > 24 || out.includes(map)) return;
    out.push(map);
    for (const wire of Object.values(map.maps)) walk(maps?.[wiredId(wire).id], depth + 1);
  };
  walk(densityMapOf(p, maps), 0);
  return out;
}

/**
 * How the renderers read a map in a density (a Fog Volume's Density Map), and the maps wired into its colours, any tree of
 * them: Max's Noise, Smoke and Cellular through space (Object XYZ, World XYZ), its Gradient and Gradient Ramp planar from
 * the object's or the world's X and Y, as boa-ray reads them (V-Ray's TexNoiseMax, TexSmoke, TexCellular, TexGradient,
 * TexGradRamp) and the views draw them alike; or why they can't. This is the one reader the views, boa-ray and the export
 * share, so the map slot offers what it says renders, and greys the rest with its reason. `maps` are the scene's, for what
 * is wired below; without them only the map itself is read.
 */
export function densityOf(map: Pick<MapRecord, "type" | "params"> & Partial<Pick<MapRecord, "id" | "maps" | "name">>, maps?: Record<Id, MapRecord>): { density: DensityMap } | { problem: string } {
  return readDensity(map, maps, 0);
}

function readDensity(map: Pick<MapRecord, "type" | "params"> & Partial<Pick<MapRecord, "id" | "maps" | "name">>, maps: Record<Id, MapRecord> | undefined, depth: number): { density: DensityMap } | { problem: string } {
  const spec = specOf(map.type);
  const label = spec?.label ?? map.type;
  const kind = DENSITY_MAPS[map.type];
  if (!kind) return { problem: `boa-ray, which renders a density map, reads ${READ} there (V-Ray's ${Object.values(DENSITY_MAPS).map((k) => k.vray).join(", ")}): ${label} isn't read.` };
  if (depth > 24) return { problem: "Its maps wire into each other in a loop." };
  const params: Params = { ...defaultsOf(map.type), ...map.params };
  const coords = String(params.coords);
  if (kind.dimensions === 3 && coords !== "World XYZ" && coords !== "Object XYZ")
    return { problem: `A ${label} on the UVs (Source ${coords}), which a fog has none of: set its Source to World XYZ or Object XYZ.` };
  if (kind.dimensions === 2 && !coords.startsWith("Planar"))
    return { problem: `A ${label} on the UVs (Mapping ${coords}), which a fog has none of: set its Mapping to Planar from World XYZ or Planar from Object XYZ.` };
  if (map.type === "gradientRamp" && ["Lighting", "Mapped", "Normal"].includes(String(params.gradientType)))
    return { problem: `A Gradient Ramp of type ${String(params.gradientType)} asks about a surface, which a fog has none of: boa-ray reads the other types.` };
  const inputs: Record<string, DensityMap> = {};
  for (const [slot, wire] of Object.entries(map.maps ?? {})) {
    const setting = spec?.settings.find((s) => s.name === slot && s.map);
    const child = maps?.[wiredId(wire).id];
    if (!setting || !child || !inUse({ type: map.type, params }, slot)) continue;
    const read = readDensity(child, maps, depth + 1);
    if ("problem" in read) return { problem: `Its ${setting.label} (${child.name}): ${read.problem}` };
    inputs[slot] = read.density;
  }
  return { density: { id: map.id ?? "", type: map.type, params, space: coords === "World XYZ" || coords === "Planar from World XYZ" ? "world" : "object", inputs } };
}

function fogOf(p: Params, maps: Record<Id, MapRecord> | undefined): FogVolume {
  const map = densityMapOf(p, maps);
  const read = map ? densityOf(map, maps) : null;
  const density = read && "density" in read ? read.density : null;
  return {
    shape: p.shape === "sphere" ? "sphere" : "box",
    width: num(p, "width", 0),
    length: num(p, "length", 0),
    height: num(p, "height", 0),
    radius: num(p, "radius", 0),
    color: typeof p.color === "string" ? p.color : "#ffffff",
    extinction: num(p, "density", 1) / Math.max(num(p, "distance", 1), 1e-6),
    anisotropy: Math.max(-0.99, Math.min(0.99, num(p, "anisotropy", 0))),
    scatterGI: p.scatterGI === true,
    density,
    unsupported: map && !density ? { name: map.name, type: map.type } : null,
  };
}

/** A Volume Grid's volume, for the exporter (vrscene.ts) and the tab's boa-ray: its file, extinction, colour and scatter direction. */
registerVolumeSource("volumeGrid", (raw) => {
  const p = raw as Params;
  return {
    path: typeof p.file === "string" ? p.file.trim() : "",
    grid: typeof p.grid === "string" && p.grid.trim() ? p.grid.trim() : "density",
    color: typeof p.color === "string" ? p.color : "#ffffff",
    extinction: Math.max(num(p, "density", 1), 0),
    anisotropy: Math.max(-0.99, Math.min(0.99, num(p, "anisotropy", 0))),
    scatterGI: p.scatterGI === true,
  };
});

/** The light the shaded views use for it; none for a dome (studio.ts scales the environment instead). */
function previewLight(type: string, p: Params): THREE.Light | null {
  const color = new THREE.Color(typeof p.color === "string" ? p.color : "#ffffff");
  const k = num(p, "intensity", 1);
  if (type === "planeLight" || type === "discLight") {
    const [w, l] = type === "planeLight" ? [num(p, "width", 0), num(p, "length", 0)] : Array(2).fill(num(p, "radius", 0) * Math.sqrt(Math.PI));
    // RectAreaLight shines down its −Z, as the light does. The views draw a disc as a square of its area; the tracers
    // read what it stands for and draw a disc where they have one.
    const light = new THREE.RectAreaLight(color, k, Math.max(w, 0.01), Math.max(l, 0.01));
    light.userData.area = areaOf(type, p);
    return light;
  }
  if (type === "sphereLight") {
    const light = new THREE.PointLight(color, k * Math.PI * num(p, "radius", 0) ** 2, 0, 2);
    light.userData.area = areaOf(type, p);
    return light;
  }
  if (type === "omniLight") return new THREE.PointLight(color, k / (metres * metres), 0, 2);
  if (type === "spotLight") {
    const falloff = THREE.MathUtils.degToRad(Math.max(num(p, "falloff", 45), 0.5));
    const hotspot = THREE.MathUtils.degToRad(Math.min(num(p, "hotspot", 43), num(p, "falloff", 45)));
    const spot = new THREE.SpotLight(color, k / (metres * metres), 0, falloff / 2, 1 - hotspot / falloff, 2);
    // three starts a spot at (0, 1, 0): left there it stood a unit off its node (a metre in a metre scene), in the
    // views and the GPU tracers alike (boa-ray, reading the document, had it right; seen 2026-12-12).
    spot.position.set(0, 0, 0);
    spot.target.position.set(0, 0, -1);
    spot.add(spot.target);
    return spot;
  }
  if (type === "directLight" || type === "sunLight") {
    const sun = new THREE.DirectionalLight(color, k);
    // A Sun's colour and strength follow its height (@3js-studio/renderers/sky): studio.ts sets them from where it points.
    if (type === "sunLight") sun.userData.sun = p;
    // At its node, as the spot (three starts it at (0, 1, 0); its direction comes from the target, which moves with it).
    sun.position.set(0, 0, 0);
    sun.target.position.set(0, 0, -1);
    sun.add(sun.target);
    const cone = type === "directLight" ? directCone(p) : null;
    if (cone) (sun as THREE.DirectionalLight & { colorNode?: unknown }).colorNode = coneColor(sun, cone);
    return sun;
  }
  return null;
}

/**
 * A Direct light's colour at the point shaded, inside its Light Cone: full within Hotspot, fading to nothing at Falloff, and none behind
 * the light. In place of the colour three takes from the light, so it carries the light's colour and strength itself.
 */
function coneColor(light: THREE.DirectionalLight, cone: DirectCone) {
  const color = uniform(new THREE.Color()).onRenderUpdate((_, self) => void self.value.copy(light.color).multiplyScalar(light.intensity));
  const toLight = uniform(new THREE.Matrix4()).onRenderUpdate((_, self) => void self.value.copy(light.matrixWorld).invert());
  const at = toLight.mul(vec4(positionWorld, 1)).xyz;
  const ramp = (x: Node<"float">, k: 0 | 1) => float(cone.fall[k]).sub(x).div(Math.max(cone.fall[k] - cone.hot[k], 1e-6)).clamp(0, 1);
  const across = cone.shape === "circle" ? ramp(length(vec2(at.x, at.y)), 0) : ramp(at.x.abs(), 0).mul(ramp(at.y.abs(), 1));
  return color.mul(smoothstep(0, 1, across)).mul(step(at.z, 0));
}

const iconMaterials = new WeakMap<THREE.LineSegments, THREE.Material>();

/**
 * Builds what draws a light. Its parts carry `userData.helper`, so exports and boa-ray skip them. `metresPerUnit` is the
 * scene's unit (scene's metresPerUnit): what its falloff and its icon's size are measured in.
 */
export function lightVisual(type: string, params: Params, wire: string, metresPerUnit = 0.0254, name = "", maps?: Record<Id, MapRecord>): THREE.Group {
  metres = metresPerUnit;
  const group = new THREE.Group();
  group.name = `${type} visual`;
  const material = new THREE.LineBasicMaterial({ color: wire });
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(iconPoints(type, params)), material);
  iconMaterials.set(lines, material);
  // Drawn in shaded and wireframe views alike, as splines are.
  lines.layers.set(LAYER.content);
  lines.layers.enable(LAYER.edges);
  lines.layers.enable(LAYER.helpers);
  group.add(lines);
  if (WIRE_PICKED.has(type)) lines.userData.wirePick = true;
  else {
    const pick = new THREE.Mesh(pickGeometry(type, params), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    pick.layers.set(LAYER.content);
    group.add(pick);
  }
  const on = flag(params, "enabled", true);
  const light = on ? previewLight(type, params) : null;
  if (light) group.add(light);
  // A Fog Volume: the views show its gizmo, as Max's; the tracers read the fog from here (traceScene.ts), its Density Map
  // from the scene's maps. A volume from a file (a Volume Grid's, or what a plugin's object renders from its cache) is its
  // own kind, which only boa-ray and the exporter read: the tab's other tracers have no grid to fill (render.ts says so).
  const volume = volumeOf(type, params, { name, metresPerUnit });
  if (volume) {
    const box = drawFileVolume(group, volume, material, inches(10));
    box.layers.set(LAYER.content);
    box.layers.enable(LAYER.edges);
    box.layers.enable(LAYER.helpers);
    box.userData.wirePick = true;
  } else if (type === "fogVolume") group.userData.fogVolume = fogOf(params, maps);
  group.traverse((o) => (o.userData.helper = true));
  return group;
}

export function disposeVisual(group: THREE.Object3D): void {
  forgetVolumeVisual(group);
  group.traverse((o) => {
    if (o instanceof THREE.LineSegments) {
      o.geometry.dispose();
      // Its own: while selected it is drawn with the views' shared selection material.
      iconMaterials.get(o)?.dispose();
    } else if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    if (o instanceof THREE.Light) o.dispose();
  });
}
