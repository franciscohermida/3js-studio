// The three.js light a light of the scene shines with in a shaded view: a preview, where boa-ray renders the real thing. In Max's object space
// (Z up), where area, spot and direct lights shine down −Z. three's physical lights fall off with distance in the scene's units, so
// intensities in boa-ray's metres are scaled to match. No Vue and nothing of the editor in it: a page that only shows a scene lights it with this too.
import { directCone, type DirectCone, type Params } from "@3js-studio/scene";
import * as THREE from "three";
import { RectAreaLightTexturesLib } from "three/addons/lights/RectAreaLightTexturesLib.js";
import { float, length, positionWorld, smoothstep, step, uniform, vec2, vec4 } from "three/tsl";
import { type Node, RectAreaLightNode } from "three/webgpu";

// WebGPU's area lights read these tables; without them any RectAreaLight, a .max file's too, turns what
// it lights black. Once, for the whole page.
RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

export const num = (p: Record<string, unknown>, name: string, d: number) => (typeof p[name] === "number" ? (p[name] as number) : d);
export const flag = (p: Params, name: string, d: boolean) => (typeof p[name] === "boolean" ? (p[name] as boolean) : d);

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

/** The light a shaded view uses for it, `metres` in a unit of the scene; none for a dome (the environment is scaled instead: studio.ts). */
export function previewLight(type: string, p: Params, metres: number): THREE.Light | null {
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
