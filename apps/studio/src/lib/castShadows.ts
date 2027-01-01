// The shadows the scene's own lights cast in the shaded views and in `look`: three's shadow maps, one for each light, drawn again only
// when something that casts, or a light, changed (looked for before each draw), so orbiting costs no more than reading them.
//
// A shader that reads shadows takes half as long again to compile, and changing to it holds the page while every material is: so a scene opens without
// them, and they come once the shaders that read them have been compiled beside the views (`compileShadows`), over a few frames. With Shadows off the lights go on casting with
// no strength, and coming back on costs nothing.
//
// Spot and Direct lights and Suns cast from one map, Omni and Sphere lights from the six sides of a cube (a sphere's from its centre). A Plane or a Disc is
// three's RectAreaLight, and a Dome and a Sky light by the environment: three casts nothing from those.
import { covered, sceneTime } from "@3js-studio/materials";
import { flagsWithin, type Id, renderedAs, type RenderFlags } from "@3js-studio/scene";
import { LAYER, type View, type Viewports } from "@3js-studio/viewport";
import * as THREE from "three";
import { bool, distance, float, lightPosition, lightTargetPosition, negateOnBackSide, normalWorldGeometry, shadowPositionWorld, texture, uniform } from "three/tsl";
import { type Node, type NodeBuilder, type NodeFrame, PointShadowNode, ShadowNode, type WebGPURenderer } from "three/webgpu";

import { baking } from "./bake/light.ts";
import { withoutCopy } from "./sceneView.ts";
import { pause, sceneArriving, yieldToPage } from "./settled.ts";
import { camerasToCompile, compileThrough, compilingForViews, drawnListeners, model, lightIdOf, nodeIdOf, onClear, sceneView, viewports } from "./studio.ts";

type Casting = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;

/** Lights casting at once: each map takes one of the 16 samplers a shader may have, and a material's own images need the rest. */
const MOST_LIGHTS = 4;
/** Samplers a shader may have, less what every lit one may take: the environment, three's reflectance table and an area light's two. A material whose images and the shadows are more takes none, rather than not being drawn at all. */
const SAMPLERS = 16 - 4;
/** Texels a map is across: a Sun's holds the whole scene. A cube has six of them. */
const SUN_MAP = 4096;
const SPOT_MAP = 2048;
const CUBE_MAP = 2048;
const CUBE_MAP_OF_MANY = 1024;
/**
 * How far off its surface a point is looked up, in the texels the map has there: what the filter reaches over, so a lit surface doesn't shade itself.
 * As far again towards the light: at an edge, off one side is along the next, which shaded a line of it.
 */
const OFFSET = 2;

/** The offset in proportion to a texel's size where the point is: three's own (`normalBias`) is one length for the whole light, too much beside a lamp or too little far from it. From where the
 * surface covers the pixel: a pixel's middle past its edge drew a dark line round every object. */
function lookedUpAt(light: Casting, texel: Node<"float">, builder: NodeBuilder): void {
  const { material, context } = builder as unknown as { material: { receivedShadowPositionNode?: Node<"vec3"> | null }; context: { shadowPositionWorld?: Node<"vec3"> } };
  const at = material.receivedShadowPositionNode ?? context.shadowPositionWorld ?? (covered as Node<"vec3">);
  const from = lightPosition(light) as Node<"vec3">;
  const sun = light instanceof THREE.DirectionalLight;
  const size = sun ? texel : texel.mul(distance(at, from));
  const towards = from.sub(sun ? (lightTargetPosition(light) as Node<"vec3">) : at).normalize();
  (shadowPositionWorld as Node<"vec3"> & { assign(v: unknown): void }).assign(at.add((negateOnBackSide(normalWorldGeometry) as Node<"vec3">).add(towards).mul(size.mul(float(OFFSET)))));
}
class FlatShadow extends ShadowNode {
  /** Where a Sun's map lies, for as long as it still does. */
  held: { from: THREE.Vector3; turn: THREE.Quaternion; sides: [number, number, number, number] } | null = null;
  /** A texel's size at one unit from the light, or anywhere for a Direct light. */
  readonly texel = uniform(0);
  override setupShadowPosition(builder: NodeBuilder): void {
    lookedUpAt(this.light as Casting, this.texel, builder);
  }
}
class CubeShadow extends PointShadowNode {
  readonly texel = uniform(0);
  override setupShadowPosition(builder: NodeBuilder): void {
    lookedUpAt(this.light as Casting, this.texel, builder);
  }
}

/** A light's shadow as set up here, on `light.shadow.shadowNode`. */
const nodes = new WeakMap<Casting, FlatShadow | CubeShadow>();
/** Those casting now. */
let casting: Casting[] = [];

const casts = (o: THREE.Object3D): o is Casting => o instanceof THREE.DirectionalLight || o instanceof THREE.SpotLight || o instanceof THREE.PointLight;

function shadowOf(light: Casting): FlatShadow | CubeShadow {
  let node = nodes.get(light);
  if (node) return node;
  node = light instanceof THREE.PointLight ? new CubeShadow(light, light.shadow) : new FlatShadow(light);
  nodes.set(light, node);
  const shadow = light.shadow as THREE.LightShadow & { shadowNode: unknown };
  shadow.shadowNode = node;
  shadow.autoUpdate = false;
  shadow.bias = -1e-6;
  // Beside content, a layer nothing is on: with content alone three takes the layers of whichever view draws first, its lines and gizmo with them.
  shadow.camera.layers.set(LAYER.content);
  shadow.camera.layers.enable(31);
  return node;
}

/**
 * Which of these lights cast: all of a few, else the strongest where the scene is. Chosen anew at every change until their shaders are being compiled (a
 * scene's lights come before what they light), and from then on only when lights come or go, since every material is compiled for the ones it has.
 */
let chosenFrom = "";
let chosen = new Set<number>();
function choose(lights: Casting[], meshes: readonly THREE.Mesh[]): Casting[] {
  const from = lights.map((l) => l.id).join();
  if (from !== chosenFrom || !(live || coming || compiling)) {
    chosenFrom = from;
    const at = new THREE.Vector3();
    const centre = middle(meshes);
    const strength = (l: Casting) => {
      const own = l.intensity * Math.max(l.color.r, l.color.g, l.color.b);
      return l instanceof THREE.DirectionalLight ? own : own / Math.max(at.setFromMatrixPosition(l.matrixWorld).distanceToSquared(centre), 1e-12);
    };
    chosen = new Set((lights.length > MOST_LIGHTS ? [...lights].sort((a, b) => strength(b) - strength(a)).slice(0, MOST_LIGHTS) : lights).map((l) => l.id));
  }
  return lights.filter((l) => chosen.has(l.id));
}

interface Reads {
  version: number;
  images: THREE.Texture[];
  time: boolean;
}
const readBy = new WeakMap<THREE.Material, Reads>();
/** The images a material reads, and whether it reads the scene's time. */
function readsOf(material: THREE.Material): Reads {
  const held = readBy.get(material);
  if (held?.version === material.version) return held;
  const found = new Set<unknown>();
  let time = false;
  for (const value of Object.values(material) as { isTexture?: boolean; isNode?: boolean; traverse?: (each: (n: { isTextureNode?: boolean; value?: unknown }) => void) => void }[]) {
    if (value?.isTexture) found.add(value);
    else if (value?.isNode)
      value.traverse?.((n) => {
        if (n.isTextureNode) found.add(n.value);
        time ||= n === (sceneTime as unknown);
      });
  }
  const reads = { version: material.version, images: [...found] as THREE.Texture[], time };
  readBy.set(material, reads);
  return reads;
}

type Cutout = THREE.MeshPhysicalMaterial & { opacityNode?: Node<"float"> | null; transmissionNode?: Node<"float"> | null; maskNode?: unknown; castShadowNode?: unknown; maskShadowNode?: unknown };
/** Those looked at, by the version they had. */
const masked = new WeakMap<THREE.Material, number>();
/** The masks made here: a copy of a material comes with its. */
const masks = new WeakSet<object>();
/**
 * What of a surface casts, where it isn't all of it: a leaf cut out of a card by its opacity, and nothing of what light mostly goes through (glass). three
 * reads a colour's alpha there, but not an opacity or a transmission by themselves.
 */
function maskShadowOf(material: THREE.Material): void {
  const m = material as Cutout;
  const had = masked.get(m);
  if (had === m.version) return;
  masked.set(m, m.version);
  // Both sides cast: with the far one alone, three's way, a point looked up a little nearer the light passes a thing's far side, a line of light at its foot.
  m.shadowSide = THREE.DoubleSide;
  // One its maker gave it says it itself.
  if (m.maskNode || m.castShadowNode || (m.maskShadowNode && !masks.has(m.maskShadowNode as object))) return;
  // See-Through is for the eye: such an object casts what it does without.
  const { opacity = 1, transparent, alphaTest } = withoutCopy(m);
  const passed = opacity * (1 - (m.transmissionNode ? 0 : (m.transmission ?? 0)));
  let through: Node<"float"> = float(passed);
  let part = false;
  const times = (by: Node<"float">) => {
    through = through.mul(by);
    part = true;
  };
  if (m.opacityNode) times(float(m.opacityNode));
  if (m.transmissionNode) times(float(m.transmissionNode).oneMinus());
  // An image blended by its alpha, not cut by it, is drawn whole into the map otherwise.
  if (transparent && !(alphaTest > 0)) {
    if (m.alphaMap) times(texture(m.alphaMap).g);
    if (m.map) times(texture(m.map).a);
  }
  const mask = part ? through.greaterThanEqual(0.5) : passed >= 0.5 ? null : bool(false);
  if (mask) masks.add(mask);
  if (had !== undefined && (mask || m.maskShadowNode)) {
    // three keeps what a material casts by its version, and may have drawn this one already.
    m.needsUpdate = true;
    masked.set(m, m.version);
  }
  m.maskShadowNode = mask;
}

/** What a shadow depends on, as last looked at: written over in place, as it is gone through at every draw. */
let seen = new Float64Array(0);
let length = 0;
/** Whether any of it changed since. */
function changedSince(meshes: readonly THREE.Mesh[], lights: readonly Casting[]): boolean {
  let changed = false;
  let at = 0;
  const put = (value: number) => {
    if (at >= seen.length) {
      const grown = new Float64Array(Math.max(1024, seen.length * 2));
      grown.set(seen);
      seen = grown;
    }
    if (seen[at] !== value) {
      seen[at] = value;
      changed = true;
    }
    at++;
  };
  const place = ({ elements }: THREE.Matrix4) => {
    for (let k = 0; k < 16; k++) if (k % 4 !== 3) put(elements[k]!);
  };
  const surface = (m: THREE.Material | undefined) => {
    put(m?.id ?? -1);
    put(m?.version ?? -1);
    const shape = m as (Cutout & { positionNode?: unknown }) | undefined;
    if (!shape || !(shape.alphaTest > 0 || shape.transparent || shape.maskShadowNode || shape.positionNode)) return;
    const { images, time } = readsOf(shape);
    // An image that cuts a shape out arrives after its material does.
    for (const image of images) put(image.version);
    if (time) put(sceneTime.value);
  };
  for (const light of lights) {
    put(light.id);
    put(light instanceof THREE.SpotLight ? light.angle : 0);
    place(light.matrixWorld);
  }
  for (const mesh of meshes) {
    const { instanceMatrix, count } = mesh as THREE.InstancedMesh;
    put(mesh.id);
    put(mesh.geometry.id);
    put((mesh.geometry.getAttribute("position") as THREE.BufferAttribute).version ?? 0);
    put(instanceMatrix ? instanceMatrix.version + count : -1);
    if (Array.isArray(mesh.material)) for (const m of mesh.material) surface(m);
    else surface(mesh.material);
    place(mesh.matrixWorld);
    const bones = (mesh as THREE.SkinnedMesh).skeleton?.bones;
    if (bones) for (const bone of bones) place(bone.matrixWorld);
    if (mesh.morphTargetInfluences) for (const share of mesh.morphTargetInfluences) put(share);
  }
  if (at !== length) changed = true;
  length = at;
  return changed;
}

/** A thing's box in the world, and the flat side of a floor or a wall: which way it faces and how thick it is. */
interface Extent {
  mesh: THREE.Mesh;
  centre: THREE.Vector3;
  half: THREE.Vector3;
  flat: { normal: THREE.Vector3; thick: number } | null;
}
const box = new THREE.Box3();
/** A figure's box where its bones have it, in its own space: round the bones, and as far past them as its surface is where it was bound. */
function posed(mesh: THREE.SkinnedMesh, bound: THREE.Box3): THREE.Box3 {
  const { bones, boneInverses } = mesh.skeleton;
  const [there, now, at, m] = [new THREE.Box3(), new THREE.Box3(), new THREE.Vector3(), new THREE.Matrix4()];
  const own = mesh.matrixWorld.clone().invert();
  bones.forEach((bone, k) => {
    there.expandByPoint(at.setFromMatrixPosition(m.copy(boneInverses[k]!).invert()).applyMatrix4(mesh.bindMatrixInverse));
    now.expandByPoint(at.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(own));
  });
  const past = Math.max(0, ...bound.max.clone().sub(there.max).toArray(), ...there.min.clone().sub(bound.min).toArray());
  return now.expandByScalar(past);
}
function extentOf(mesh: THREE.Mesh): Extent | null {
  const { geometry } = mesh;
  const copies = mesh as THREE.InstancedMesh;
  const skinned = mesh as THREE.SkinnedMesh;
  if (copies.isInstancedMesh) {
    if (!copies.boundingBox) copies.computeBoundingBox();
    box.copy(copies.boundingBox!);
  } else {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    box.copy(skinned.isSkinnedMesh && skinned.skeleton?.bones.length ? posed(skinned, geometry.boundingBox!) : geometry.boundingBox!);
  }
  const { elements } = mesh.matrixWorld;
  // How large it is along each of its own axes, in the world.
  const own = box.getSize(new THREE.Vector3());
  const sizes = [0, 1, 2].map((k) => own.getComponent(k) * Math.hypot(elements[4 * k]!, elements[4 * k + 1]!, elements[4 * k + 2]!));
  const thin = sizes.indexOf(Math.min(...sizes));
  const wide = Math.max(...sizes);
  box.applyMatrix4(mesh.matrixWorld);
  const centre = box.getCenter(new THREE.Vector3());
  // A broken mesh (a corner that is no number) has no extent, and says nothing of the others'.
  if (box.isEmpty() || !Number.isFinite(centre.lengthSq()) || !Number.isFinite(wide)) return null;
  const flat = sizes[thin]! < 0.02 * wide ? { normal: new THREE.Vector3(...([0, 1, 2].map((k) => elements[4 * thin + k]!) as [number, number, number])), thick: sizes[thin]! } : null;
  // An axis of no length (a plane scaled to nothing across) turns to the cross of the other two.
  if (flat && flat.normal.lengthSq() < 1e-24) {
    const [a, b] = [0, 1, 2].filter((k) => k !== thin).map((k) => new THREE.Vector3(elements[4 * k]!, elements[4 * k + 1]!, elements[4 * k + 2]!));
    flat.normal.crossVectors(a!, b!);
  }
  flat?.normal.normalize();
  return { mesh, centre, half: box.getSize(new THREE.Vector3()).multiplyScalar(0.5), flat };
}

/** How far a box reaches along a way, from its centre. */
const reach = (half: THREE.Vector3, way: THREE.Vector3) => half.x * Math.abs(way.x) + half.y * Math.abs(way.y) + half.z * Math.abs(way.z);

/** A Direct light's map laid over what casts (its sides), and from the first of it to the last thing it can fall on (near and far). */
function fitSun(light: THREE.DirectionalLight, node: FlatShadow, all: readonly Extent[]): void {
  const { shadow } = light;
  const { camera } = shadow;
  const from = new THREE.Vector3().setFromMatrixPosition(light.matrixWorld);
  const to = new THREE.Vector3().setFromMatrixPosition(light.target.matrixWorld);
  camera.position.copy(from);
  camera.lookAt(to);
  camera.updateMatrixWorld();
  const [across, up, back] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  camera.matrixWorld.extractBasis(across, up, back);
  const range = (list: readonly Extent[]) => {
    const out = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    const rel = new THREE.Vector3();
    for (const e of list) {
      rel.subVectors(e.centre, from);
      [across, up, back].forEach((axis, k) => {
        const [middle, r] = [rel.dot(axis), reach(e.half, axis)];
        out[2 * k] = Math.min(out[2 * k]!, middle - r);
        out[2 * k + 1] = Math.max(out[2 * k + 1]!, middle + r);
      });
    }
    return out;
  };
  // Ground: flat, large, and with nothing past it for its shadow to fall on. It would spread the map over all of itself for nothing.
  const travel = back.clone().negate();
  const largest = Math.max(...all.map((e) => e.half.length()));
  const isGround = (e: Extent): boolean => {
    if (!e.flat || e.half.length() < 0.25 * largest) return false;
    const past = e.flat.normal.clone();
    if (past.dot(travel) < 0) past.negate();
    const rel = new THREE.Vector3();
    // Things stand a little into it.
    return all.every((o) => o === e || (o.flat && Math.abs(o.flat.normal.dot(past)) > 0.999 && Math.abs(rel.subVectors(o.centre, e.centre).dot(past)) <= 1e-3 * largest) || rel.subVectors(o.centre, e.centre).dot(past) + reach(o.half, past) <= e.flat!.thick + 0.02 * o.half.length());
  };
  const casters = all.filter((e) => e.mesh.castShadow && !isGround(e));
  if (!casters.length) {
    // Nothing to shade: a small map of nothing.
    Object.assign(camera, { left: -1, right: 1, bottom: -1, top: 1, near: 0, far: 1 });
    camera.updateProjectionMatrix();
    return;
  }
  const c = range(casters);
  const r = range(all.filter((e) => e.mesh.receiveShadow));
  const inside = (k: number, sign: 1 | -1) => (sign > 0 ? Math.min(c[k]!, r[k]!) : Math.max(c[k]!, r[k]!));
  let sides = [inside(0, -1), inside(1, 1), inside(2, -1), inside(3, 1)] as [number, number, number, number];
  if (!(sides[1] > sides[0]) || !(sides[3] > sides[2])) sides = [c[0]!, c[1]!, c[2]!, c[3]!];
  // The map kept while what casts stays within it and fills half of it: fitted at each step of a drag, every edge in the scene would crawl.
  const held = node.held;
  const area = ([a, b, d, e]: readonly number[]) => (b! - a!) * (e! - d!);
  const turned = held && !held.turn.equals(camera.quaternion);
  if (held && !turned && held.from.equals(from) && sides[0] >= held.sides[0] && sides[1] <= held.sides[1] && sides[2] >= held.sides[2] && sides[3] <= held.sides[3] && area(sides) > 0.5 * area(held.sides)) sides = held.sides;
  else {
    const [mx, my] = [0.02 * (sides[1] - sides[0]), 0.02 * (sides[3] - sides[2])];
    sides = [sides[0] - mx, sides[1] + mx, sides[2] - my, sides[3] + my];
    node.held = { from, turn: camera.quaternion.clone(), sides };
  }
  // Ahead of the light is −z: what casts nearest it to what a shadow falls on farthest off. One with a cone lights nothing behind it.
  const depth = Math.max(c[5]! - Math.min(c[4]!, r[4]!), 1e-9);
  const near = -c[5]! - 0.01 * depth;
  const far = -Math.min(c[4]!, r[4]!) + 0.01 * depth;
  const cone = !!(light as { colorNode?: unknown }).colorNode;
  Object.assign(camera, { left: sides[0], right: sides[1], bottom: sides[2], top: sides[3], near: cone ? Math.max(near, 0) : near, far: Math.max(far, cone ? 1e-9 : -Infinity) });
  camera.updateProjectionMatrix();
  node.texel.value = Math.max(sides[1] - sides[0], sides[3] - sides[2]) / shadow.mapSize.x;
}

/** A lamp's map, from close by it to the farthest thing it can reach. */
function fitLamp(light: THREE.SpotLight | THREE.PointLight, node: FlatShadow | CubeShadow, all: readonly Extent[]): void {
  const { shadow } = light;
  const at = new THREE.Vector3().setFromMatrixPosition(light.matrixWorld);
  let far = 0;
  for (const e of all) far = Math.max(far, e.centre.distanceTo(at) + e.half.length());
  shadow.camera.far = Math.max(far * 1.01, 1e-6);
  shadow.camera.near = shadow.camera.far * 1e-4;
  shadow.camera.updateProjectionMatrix();
  node.texel.value = (2 * (light instanceof THREE.SpotLight ? Math.tan(Math.min(light.angle, 1.5)) : 1)) / shadow.mapSize.x;
}

const middle = (meshes: readonly THREE.Mesh[]): THREE.Vector3 => {
  const whole = new THREE.Box3();
  const at = new THREE.Vector3();
  for (const mesh of meshes) whole.expandByPoint(at.setFromMatrixPosition(mesh.matrixWorld));
  return whole.isEmpty() ? at.set(0, 0, 0) : whole.getCenter(at);
};
/** The lights that cast from here on, each with its shadow set up; none of them does yet while `live` is off. */
function cast(lights: Casting[], meshes: readonly THREE.Mesh[]): void {
  casting = choose(lights, meshes);
  const cubes = casting.filter((l) => l instanceof THREE.PointLight).length;
  for (const light of lights) {
    const now = live && casting.includes(light);
    if (light.castShadow !== now) light.castShadow = now;
  }
  for (const light of casting) {
    shadowOf(light);
    const size = light instanceof THREE.DirectionalLight ? SUN_MAP : light instanceof THREE.SpotLight ? SPOT_MAP : cubes > 2 ? CUBE_MAP_OF_MANY : CUBE_MAP;
    light.shadow.mapSize.set(size, size);
  }
}
/** The meshes `flag` has seen. */
const flagged = new WeakSet<THREE.Object3D>();
/** What each mesh casts and takes, by its object's properties and its material; whether any of it changed. */
function flag(meshes: readonly THREE.Mesh[]): boolean {
  let changed = false;
  const flags = new Map<Id, RenderFlags>();
  for (const mesh of meshes) {
    flagged.add(mesh);
    const id = nodeIdOf(mesh);
    let node = flags.get(id ?? "");
    if (!node) flags.set(id ?? "", (node = renderedAs(model.doc, id ?? "")));
    const f = flagsWithin(node, mesh.userData.placedRender as RenderFlags | undefined);
    const own = { cast: f.renderable && f.castShadows, receive: f.receiveShadows };
    for (const m of [mesh.material].flat()) if (m) maskShadowOf(m);
    const receive = own.receive && [mesh.material].flat().every((m) => !m || readsOf(m).images.length + casting.length <= SAMPLERS);
    if (mesh.castShadow === own.cast && mesh.receiveShadow === receive) continue;
    mesh.castShadow = own.cast;
    mesh.receiveShadow = receive;
    changed = true;
  }
  return changed;
}
const isLight = (o: THREE.Object3D): o is Casting => (o as THREE.Light).isLight && casts(o) && !o.parent?.userData.viewAid;

/** Before something new is compiled for the views: with the shadows it will be drawn with, or its first draw compiles it all again. Whether the lights cast. */
export function shadowsToCompile(drawn: readonly THREE.Object3D[]): boolean {
  if (baking.value) return live;
  const lights: Casting[] = [];
  sceneView.root.traverseVisible((o) => void (isLight(o) && lights.push(o)));
  // What was just made hasn't its place yet, and the lights are chosen by it.
  for (const each of [...lights, ...drawn]) each.updateWorldMatrix(true, true);
  const meshes: THREE.Mesh[] = [];
  for (const each of drawn) each.traverse((o) => void ((o as THREE.Mesh).isMesh && !o.userData.helper && meshes.push(o as THREE.Mesh)));
  const all = new Set(meshes);
  sceneView.root.traverseVisible((o) => void ((o as THREE.Mesh).isMesh && all.add(o as THREE.Mesh)));
  cast(lights, [...all]);
  flag(meshes);
  return live;
}

/** Whether the lights cast: once the shaders that read their shadows are there. */
let live = false;
/** The shaders there and the lights not casting yet: whose map has been drawn. A map's first draw sets up every thing in it, a tenth of a second in a scene of hundreds: so one to a frame. */
let coming: Set<Casting> | null = null;
/**
 * The kinds of camera shaded as the lights began to cast whose views haven't the shadows yet. Only those: a shader made for a light that doesn't cast
 * throws its shadow away for every view, so one changed to another kind later has them from its first draw.
 */
const awaiting = new Set<boolean>();
/** The kind being set up to have them. */
let settingUp: boolean | null = null;
const kindOf = (view: View) => view.camera instanceof THREE.OrthographicCamera;
export const shadowsLive = (): boolean => live;
export const lightsCast = (): boolean => live && !awaiting.size;
/** The renderer compiling them: one made anew after its device was lost doesn't wait for the old one's. */
let compiling: WebGPURenderer | null = null;
let again: ReturnType<typeof setTimeout> | undefined;
/** Asked for by a picture, where no view shows them. */
let asked = false;
/** Whether the scene has anything to cast or take a shadow: with its lights alone, those that cast would be chosen, and compiled for, by nothing. */
let things = false;

/** What `mesh` is to the shader of one of its materials, drawn by nothing: its geometry and that material where it is. */
function twinOf(mesh: THREE.Mesh, material: THREE.Material): THREE.Mesh {
  const { geometry } = mesh;
  const copies = mesh as THREE.InstancedMesh;
  const skinned = mesh as THREE.SkinnedMesh;
  let twin: THREE.Mesh;
  if (copies.isInstancedMesh) {
    const made = new THREE.InstancedMesh(geometry, material, 0);
    twin = Object.assign(made, { instanceMatrix: copies.instanceMatrix, instanceColor: copies.instanceColor, count: copies.count });
  } else if (skinned.isSkinnedMesh) {
    const made = new THREE.SkinnedMesh(geometry, material);
    made.bind(skinned.skeleton, skinned.bindMatrix);
    twin = made;
  } else twin = new THREE.Mesh(geometry, material);
  twin.userData = mesh.userData;
  twin.layers.mask = mesh.layers.mask;
  twin.matrixAutoUpdate = false;
  twin.matrix.copy(mesh.matrixWorld);
  twin.frustumCulled = false;
  twin.castShadow = mesh.castShadow;
  twin.receiveShadow = mesh.receiveShadow;
  return twin;
}

/** What a light's shadow is made of, once a shader has read it. */
const partsOf = (light: Casting) => shadowOf(light) as unknown as { _node: unknown; shadowMap: unknown };
/** How many are left to the graphics driver at once, the views drawn meanwhile. */
const COMPILED_AT_ONCE = 6;
/** The longest their making holds the page before the views have a turn, in milliseconds: one alone may take longer. */
const A_TURN = 8;
const hidden = () => document.visibilityState === "hidden";
/** To be waited for between one thing made and the next: gives the views and what else the page has to do theirs once a turn is over. */
function turns(): () => Promise<void> {
  let turn = performance.now();
  return async () => {
    if (performance.now() - turn < A_TURN) return;
    // A hidden tab, asked for a picture, slows timers to one a second.
    await (hidden() ? yieldToPage() : new Promise((r) => setTimeout(r, 0)));
    turn = performance.now();
  };
}
/** A thing to make what draws it for, with its material on this side. */
interface Kind {
  mesh: THREE.Mesh;
  side: THREE.Side;
}
/** What has surfaces and is drawn now. */
function meshesDrawn(v: Viewports): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  v.scene.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.layers.isEnabled(LAYER.content) && mesh.geometry.getAttribute("position")?.count) meshes.push(mesh);
  });
  return meshes;
}
/** One of each kind of thing the views draw now. */
function kindsDrawn(v: Viewports): Kind[] {
  const kinds = new Map<string, Kind>();
  for (const mesh of meshesDrawn(v)) {
    const { attributes, index } = mesh.geometry;
    const how = [Object.entries(attributes).map(([name, a]) => `${name}${a.itemSize}${a.array.constructor.name}`), !!index, (mesh as THREE.InstancedMesh).isInstancedMesh ? mesh.id : 0, (mesh as THREE.SkinnedMesh).isSkinnedMesh ? mesh.id : 0, mesh.matrixWorld.determinant() < 0, mesh.receiveShadow, mesh.castShadow].join("|");
    for (const material of new Set([mesh.material].flat())) {
      if (!material) continue;
      const { id, transparent, side: own, forceSinglePass, transmission = 0, transmissionNode } = material as THREE.MeshPhysicalMaterial & { transmissionNode?: unknown };
      // What is seen through is drawn in two passes, its far side and then its near one: each a thing of its own, as three holds one shader for a thing.
      const twice = own === THREE.DoubleSide && !forceSinglePass && (transparent || transmission > 0 || !!transmissionNode);
      for (const side of twice ? [THREE.BackSide, THREE.FrontSide] : [own]) {
        const kind = `${id}|${side}|${how}`;
        if (!kinds.has(kind)) kinds.set(kind, { mesh: twinOf(mesh, material), side });
      }
    }
  }
  return [...kinds.values()];
}
/**
 * Makes what the views will draw with the lights casting, between their draws; false where it is to be done again, lights having come or gone meanwhile.
 *
 * Made for the scene's own lights, each casting for the moment a shader is made and no draw sees: three knows a shader by the lights it was made for, and
 * for others like them every one was made again in the frame the shadows came, seconds of it in a scene of hundreds of materials.
 */
async function compileShadows(v: Viewports, kinds: readonly Kind[]): Promise<boolean> {
  const from = chosenFrom;
  const lights = [...casting];
  const { renderer } = v;
  const maps = new THREE.Scene();
  const parts = new Map<Casting, unknown>();
  const over = () => from !== chosenFrom || !!baking.value || aside || viewports.value !== v;
  /** three makes the first thing it is asked for within the call, so one at a time: made later, without the shadows, it would throw them away. */
  const make = ({ mesh, side }: Kind, camera: THREE.Camera) => {
    const material = mesh.material as THREE.Material;
    const own = material.side;
    const cast = lights.map((l) => l.castShadow);
    for (const l of lights) l.castShadow = true;
    material.side = side;
    try {
      return awaited(compileThrough(v, new THREE.Group().add(mesh), v.scene, camera));
    } finally {
      material.side = own;
      lights.forEach((l, k) => (l.castShadow = cast[k]!));
    }
  };
  const others = turns();
  // The first shader to read a light's shadow sets it up, and is known from then on as one made before it was: made here, and again with the rest.
  await make(kinds[0]!, camerasToCompile(v)[0]!);
  for (let k = 0; k < kinds.length; k += COMPILED_AT_ONCE) {
    const some = kinds.slice(k, k + COMPILED_AT_ONCE);
    const waits: Promise<void>[] = [];
    for (const kind of some)
      for (const camera of camerasToCompile(v)) {
        if (over()) return false;
        waits.push(make(kind, camera));
        await others();
      }
    await Promise.all(waits);
    // Something made without shadows meanwhile threw them away, and what was made with them. A scene that goes on doing it has them all the same.
    if (!areKept(parts) && ++thrown <= MOST_THROWN) return false;
    // Then into the lights' maps, which three leaves out of a compile: what draws a thing there is made here, not all of it as the shadows come.
    maps.children = some.map((kind) => kind.mesh);
    for (const l of lights) {
      if (over()) return false;
      if (partsOf(l)._node) parts.set(l, partsOf(l)._node);
      if (partsOf(l).shadowMap) shadowOf(l).updateShadow({ renderer, scene: maps, camera: l.shadow.camera } as unknown as NodeFrame);
      await others();
    }
  }
  compiledWith = parts;
  return !over();
}
/** The lights' shadows the shaders were made with, and whether they are still those. */
let compiledWith = new Map<Casting, unknown>();
const areKept = (parts: Map<Casting, unknown>) => [...parts].every(([l, node]) => partsOf(l)._node === node);
/** How often they were thrown away in this scene, and how often that starts it all again. */
let thrown = 0;
const MOST_THROWN = 2;
/** One of several to be waited for together: until then its failing isn't one nobody looks at. */
function awaited(p: Promise<void>): Promise<void> {
  p.catch(() => {});
  return p;
}

/**
 * What three keeps for each thing it draws, made for a kind of camera with the lights casting before its views draw so: hundreds of them in that one draw
 * held the page a third of a second, their shaders long there.
 */
async function setUp(v: Viewports, camera: THREE.Camera, kind: boolean): Promise<void> {
  const others = turns();
  const waits: Promise<void>[] = [];
  for (const mesh of meshesDrawn(v)) {
    const root = new THREE.Group();
    // Still where it is in the scene.
    root.children = [mesh];
    await others();
    if (settingUp !== kind || viewports.value !== v || baking.value || aside) return;
    waits.push(awaited(compileThrough(v, root, v.scene, camera)));
  }
  await Promise.all(waits);
}

/** Has the scene's lights cast as soon as the shaders are there. Called in a view's draw, with what it draws visible. */
function castSoon(v: Viewports): void {
  if (live || coming || compiling === v.renderer || !things || !casting.length || baking.value || !(asked || v.views.some(viewShadows))) return;
  // Asked again when it may all have come: what lands later would be compiled as it lands, and hold the page.
  if (sceneArriving().length || compilingForViews()) {
    clearTimeout(again);
    again = setTimeout(() => v.requestRender(), 250);
    return;
  }
  const kinds = kindsDrawn(v);
  if (!kinds.length) return;
  const from = scenes;
  const on = (compiling = v.renderer);
  void compileShadows(v, kinds)
    .catch((error) => {
      console.error("3js Studio: the shaders of the shadows couldn't be compiled ahead:", error);
      return true;
    })
    .then((drew) => {
      if (compiling !== on) return;
      compiling = null;
      // Another scene opened meanwhile compiles its own.
      if (drew && from === scenes) {
        coming = new Set();
        redraw = true;
      }
      v.requestRender();
    });
}
/** Waits, at most `limit` milliseconds, until the scene's lights cast (at once where none could): false when they don't yet. */
export async function shadowsReady(limit: number): Promise<boolean> {
  const until = performance.now() + limit;
  asked = true;
  try {
    while (!lightsCast() && performance.now() < until) {
      const v = viewports.value;
      if (!v || baking.value) break;
      // A hidden tab draws no frames of its own.
      if (compiling !== v.renderer) v.render();
      if (!compiling && !(things && casting.length)) break;
      await pause(50);
    }
  } finally {
    asked = false;
  }
  return lightsCast() || !things || !casting.length;
}

/**
 * Makes the scene's shadows current before a draw: which lights cast, which things cast and take shadows (Object Properties' flags), and the maps marked
 * to be drawn again if any of it changed. World matrices are up to date. Called with what the draw shows visible, so what is hidden casts nothing.
 */
export function prepareShadows(renderer: WebGPURenderer): void {
  const meshes: THREE.Mesh[] = [];
  const lights: Casting[] = [];
  sceneView.root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      if (!mesh.userData.helper && mesh.layers.isEnabled(LAYER.content) && mesh.geometry.getAttribute("position")?.count) meshes.push(mesh);
    } else if (isLight(o)) lights.push(o);
  });
  // Another renderer (the GPU was lost and the views made again) has none of the maps, nor of the shaders that read them.
  if (drawnBy !== renderer) {
    redraw = true;
    live = false;
    coming = null;
    awaiting.clear();
    settingUp = null;
  }
  drawnBy = renderer;
  things = meshes.length > 0;
  const changed = changedSince(meshes, lights);
  if (!changed && !stale && !redraw) return;
  stale = false;
  cast(lights, meshes);
  if (flag(meshes) || changed) redraw = true;
  if (!(live || coming) || !redraw) return;
  redraw = false;
  const extents = meshes.map(extentOf).filter((e) => !!e);
  for (const light of casting) {
    const node = shadowOf(light);
    if (light instanceof THREE.DirectionalLight) fitSun(light, node as FlatShadow, extents);
    else fitLamp(light, node, extents);
    light.shadow.needsUpdate = true;
  }
}
/** Whether the document was drawn again, so that an object's flags may have changed, which a draw can't see: read again at the next. */
let stale = true;
export function registerCastShadows(): void {
  drawnListeners.push(() => (stale = true));
  onClear(() => {
    live = false;
    coming = null;
    awaiting.clear();
    settingUp = null;
    thrown = 0;
    scenes++;
  });
}
/** How many scenes were here before. */
let scenes = 0;
/** The maps to be drawn again whatever changed. */
let redraw = true;
let drawnBy: WebGPURenderer | null = null;

/** Before the views draw: their shadows, if any of them shows them. A bake has the lights as it needs them, and is left to it. */
export function castInViews(v: Viewports): void {
  if (baking.value || aside) return;
  v.renderer.shadowMap.enabled = true;
  if (asked || v.views.some(viewShadows)) return prepareShadows(v.renderer);
  // With Shadows off too: whether a thing takes shadows is part of its shader, which would be another one than was compiled ahead.
  const met: THREE.Mesh[] = [];
  sceneView.root.traverseVisible((o) => void ((o as THREE.Mesh).isMesh && !flagged.has(o) && !o.userData.helper && o.layers.isEnabled(LAYER.content) && met.push(o as THREE.Mesh)));
  if (met.length) flag(met);
}

/**
 * The lights' maps that are to be drawn again, as the views are about to draw: three would draw each in the middle of the first view to read it, and
 * sets up what it draws there apart from what it draws elsewhere.
 */
export function drawShadowMaps(v: Viewports): void {
  if (baking.value || aside || !(live || coming)) return;
  const { renderer, scene } = v;
  // After this one, what waits for the page let in between: one that draws when asked forgets what is asked while it draws.
  const another = () => void setTimeout(() => v.requestRender(), 30);
  const draw = (light: Casting) => {
    const { shadow } = light;
    if (!shadow.needsUpdate || !partsOf(light).shadowMap) return;
    scene.updateMatrixWorld();
    shadowOf(light).updateShadow({ renderer, scene, camera: shadow.camera } as unknown as NodeFrame);
    shadow.needsUpdate = false;
  };
  if (live) {
    casting.forEach(draw);
    // A kind of view more.
    const next = v.views.find((view) => view.shading === "shaded" && awaiting.has(kindOf(view)));
    if (!next) return awaiting.clear();
    const kind = kindOf(next);
    if (settingUp !== kind) {
      settingUp = kind;
      return void setUp(v, next.camera, kind).catch((error) => console.error("3js Studio: what the views draw couldn't be set up for the shadows ahead:", error)).then(another);
    }
    // Set up, or the views are to be drawn meanwhile: without the shadows, that would undo it.
    awaiting.delete(kind);
    settingUp = null;
    return another();
  }
  // Thrown away since they were compiled: to be compiled again.
  if (!areKept(compiledWith) && ++thrown <= MOST_THROWN) {
    coming = null;
    return another();
  }
  // Nobody watches a hidden tab's frames, and what asked for the shadows there waits for each.
  if (hidden()) casting.forEach(draw);
  const next = hidden() ? undefined : casting.find((l) => !coming!.has(l));
  if (next) {
    draw(next);
    coming!.add(next);
  } else {
    coming = null;
    live = true;
    if (!hidden()) for (const view of v.views) if (view.shading === "shaded") awaiting.add(kindOf(view));
  }
  another();
}

/** A view about to draw: its shadows as it shows them. None once all are drawn: what is compiled until the next draw is for lights that cast. */
export function castInView(v: Viewports, view: View | null): void {
  if (aside || baking.value) return;
  for (const light of casting) light.castShadow = live && !(view && awaiting.has(kindOf(view)));
  if (!view) return;
  shadowStrength(viewShadows(view) ? 1 : 0);
  castSoon(v);
}

/** Whether a view draws shadows: shaded, with Shadows on in its shading menu. */
export const viewShadows = (view: View): boolean => view.shading === "shaded" && view.shadows;

/** One draw off screen with the shadows of what is visible, or with none whatever the views have. World matrices are up to date. */
export function drawWithShadows(renderer: WebGPURenderer, on: boolean, draw: () => void): void {
  const { shadowMap } = renderer;
  const was = shadowMap.enabled;
  const strengths = casting.map((light) => [light, light.shadow.intensity] as const);
  if (on && !baking.value) prepareShadows(renderer);
  shadowMap.enabled = on;
  if (on) shadowStrength(1);
  try {
    draw();
  } finally {
    shadowMap.enabled = was;
    for (const [light, strength] of strengths) light.shadow.intensity = strength;
  }
}
/** The scene's lights that light the views and cast nothing in them, by their nodes (for a placed scene's, the one that places it): of a kind three has no shadow for, or past the most that cast at once. */
export function lightsWithoutShadows(): Id[] {
  return [...new Set(sceneView.lights().filter((l) => l.params.enabled !== false && !casting.some((c) => lightIdOf(c) === l.id)).map((l) => l.node))];
}
/** Their strength in one draw: a view with Shadows off beside one with them on takes nothing from the maps they share, without another shader. */
export function shadowStrength(strength: 0 | 1): void {
  // The views draw on during a bake, whose shadows these are then.
  if (aside) return;
  for (const light of casting) light.shadow.intensity = strength;
}

/** Whether something else has the lights' shadows. */
let aside = false;
/** Puts these shadows aside for what sets up its own on the scene's lights (a bake); answers how to give them back. */
export function setShadowsAside(): () => void {
  aside = true;
  // Those that cast here before too, still set up for it.
  const set: Casting[] = [];
  sceneView.root.traverse((o) => void (casts(o) && nodes.has(o) && set.push(o)));
  const was = set.map((light) => {
    const shadow = light.shadow as THREE.LightShadow & { shadowNode: unknown };
    const { castShadow } = light;
    const { bias, autoUpdate } = shadow;
    const [size, mask] = [shadow.mapSize.clone(), shadow.camera.layers.mask];
    return { light, shadow, castShadow, bias, autoUpdate, size, mask, node: shadow.shadowNode };
  });
  const again = (light: Casting) => light.dispatchEvent({ type: "dispose" } as never);
  sceneView.root.traverse((o) => {
    for (const m of [(o as THREE.Mesh).material ?? []].flat() as Cutout[]) {
      if (!masked.has(m)) continue;
      // Looked at anew once given back.
      masked.set(m, -1);
      m.shadowSide = null;
      if (masks.has(m.maskShadowNode as object)) Object.assign(m, { maskShadowNode: null, needsUpdate: true });
    }
  });
  for (const { light, shadow } of was) {
    light.castShadow = false;
    Object.assign(shadow, { shadowNode: null, bias: 0, autoUpdate: true, intensity: 1 });
    shadow.mapSize.set(512, 512);
    shadow.camera.layers.set(0);
    again(light);
  }
  return () => {
    for (const { light, shadow, castShadow, bias, autoUpdate, size, mask, node } of was) {
      Object.assign(shadow, { shadowNode: node, bias, autoUpdate });
      shadow.mapSize.copy(size);
      shadow.camera.layers.mask = mask;
      light.castShadow = castShadow;
      again(light);
    }
    aside = false;
    redraw = true;
  };
}
