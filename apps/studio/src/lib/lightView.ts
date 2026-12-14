// How a light (or a camera) shows in the views: its icon as lines in its colour (a rectangle and an arrow for a
// Plane, a cone for a Spot, three rings for a Sphere...), an invisible shape a click picks it by,
// and a three.js light that lights the shaded views (a preview: RectAreaLight, PointLight, SpotLight,
// DirectionalLight; boa-ray renders the real thing). Everything is in Max's object space (Z up), where
// area, spot and direct lights shine down −Z. Lengths are in the scene's unit: three's physical
// lights fall off with distance in those units, so intensities in boa-ray's metres are scaled to match, and icons keep the
// size Max draws them at, in inches whatever the unit.
import { cameraFov, type Params } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { RectAreaLightTexturesLib } from "three/addons/lights/RectAreaLightTexturesLib.js";
import { RectAreaLightNode } from "three/webgpu";

// WebGPU's area lights read these tables; without them any RectAreaLight, a .max file's too, turns what
// it lights black. Once, for the whole page.
RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

/** Metres in a scene unit, for the light being built (lightVisual sets it): candela over metres² become candela over units². */
let metres = 0.0254;
/** A size Max draws in inches, in the scene's units. */
const inches = (n: number) => (n * 0.0254) / metres;

const num = (p: Params, name: string, d: number) => (typeof p[name] === "number" ? (p[name] as number) : d);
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
      const r = inches(type === "sunLight" ? 14 : 8);
      const out = [...circle(r, "xy")];
      for (const t of [0, 0.25, 0.5, 0.75]) {
        const a = new THREE.Vector3(Math.cos(t * Math.PI * 2) * r, Math.sin(t * Math.PI * 2) * r, 0);
        out.push(a, a.clone().setZ(-inches(30)));
      }
      return [...out, ...arrow(inches(30))];
    }
  }
  return [];
}

/**
 * Helpers drawn as a cage or a cross, picked by their lines as Max picks them: a click elsewhere goes through to what is
 * inside or behind (a big Dummy round a scene had a ball at its centre that took the clicks meant for what it held).
 */
// Picked by their wire: a Fog Volume holds objects, which a click inside it picks.
const WIRE_PICKED = new Set(["dummy", "point", "target", "fogVolume", "grid"]);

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
}
function fogOf(p: Params): FogVolume {
  return {
    shape: p.shape === "sphere" ? "sphere" : "box",
    width: num(p, "width", 0),
    length: num(p, "length", 0),
    height: num(p, "height", 0),
    radius: num(p, "radius", 0),
    color: typeof p.color === "string" ? p.color : "#ffffff",
    extinction: num(p, "density", 1) / Math.max(num(p, "distance", 1), 1e-6),
    anisotropy: Math.max(-0.99, Math.min(0.99, num(p, "anisotropy", 0))),
  };
}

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
    return sun;
  }
  return null;
}

const iconMaterials = new WeakMap<THREE.LineSegments, THREE.Material>();

/**
 * Builds what draws a light. Its parts carry `userData.helper`, so exports and boa-ray skip them. `metresPerUnit` is the
 * scene's unit (scene's metresPerUnit): what its falloff and its icon's size are measured in.
 */
export function lightVisual(type: string, params: Params, wire: string, metresPerUnit = 0.0254): THREE.Group {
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
  // A Fog Volume: the views show its gizmo, as Max's; the tracers read the fog from here (traceScene.ts).
  if (type === "fogVolume") group.userData.fogVolume = fogOf(params);
  group.traverse((o) => (o.userData.helper = true));
  return group;
}

export function disposeVisual(group: THREE.Object3D): void {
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
