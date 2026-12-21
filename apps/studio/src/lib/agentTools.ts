// Tools for an agent modelling in the studio: its own eye and hand, apart from the views the user looks at. A person
// sees the model in the viewports and reaches into it with the mouse; an agent gets neither, so these give it the same:
// `look` draws any view off screen (in a tab in the background too) with a reference image laid over it, `view_point`
// turns pixels of a look into points of the scene and back, `measure` and `mesh_check` read sizes, sections and broken
// geometry to a tenth of a millimetre, `poly_select` and `poly_edit` pick and edit an Edit Poly's parts by where they
// are and which way they face (the mouse picks by index on screen; an agent can't see indices), and `run_script` runs
// a Listener script, many edits in one undo step. Without them, an agent modelling an object to a 2D drawing matches it
// by eye from renders: the proportions drift, and Booleans leave faults nobody sees until a person looks. 3dsmax-mcp's
// agent_viewport, inspect_mesh, geometry_qa and blender-mcp's `look` were the references (docs/scripting.md).
import { fromWorld, toWorld } from "@3js-studio/script";
import { cameraFov, type Id, isShown, metresPerUnit, type NoteRecord, type PolyMesh, type SubObjectSelection, unitsOf } from "@3js-studio/scene";
import { allAt, convertSelection, fromBytes, grow, loop, type PolyLevel, ring, shrink, toBytes } from "@3js-studio/poly";
import { LAYER } from "@3js-studio/viewport";
import { editPoly, type PolyEditStep, polyEdges } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { float, positionView, uniform, vec3 } from "three/tsl";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { MeshBVH } from "three-mesh-bvh";

import { assetOf } from "./materials/assets.ts";
import { materialsSettled } from "./settled.ts";
import { topologyOf } from "./poly/editPoly.ts";
import { model, nodeIdOf, sceneView, studioEnvironment, viewports } from "./studio.ts";
import { applyLook, type BakeLook } from "./sceneView.ts";
import { matchCamera } from "./cameraMatch.ts";
import { addNote, drawNotesOnCanvas, lengthMm, type MarkInput, markShape, marksOf, noteOf, notesList, setNoteState } from "./notes.ts";

type Vec3 = [number, number, number];
type Content = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
export interface AgentTool {
  name: string;
  description: string;
  inputSchema: object;
  readOnly: boolean;
  execute: (args: Record<string, unknown>) => Promise<{ content: Content[]; isError?: boolean }>;
}

/** Metres to a tenth of a millimetre: what a modeller measures by. */
const mm = (n: number) => Math.round(n * 10000) / 10000;
const mmv = (v: ArrayLike<number>) => Array.from(v, mm) as Vec3;
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const vec = (v: unknown, fallback?: Vec3): Vec3 | undefined => (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number") ? (v as Vec3) : fallback);
/** A point or direction of Max's axes (Z up) in the scene's (Y up), and back. */
const inScene = (v: Vec3) => new THREE.Vector3(...toWorld(v));
const inMax = (v: THREE.Vector3) => fromWorld([v.x, v.y, v.z]);

/** Every shown object with a surface drawn now, by id. */
function shownSurfaces(): string[] {
  return Object.values(model.doc.nodes)
    .filter((n) => isShown(model.doc, n) && ownMeshes(n.id).length)
    .map((n) => n.id);
}

function nodeOf(ref: string) {
  const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
  if (!node) throw new Error(`There is no object ${ref}.`);
  return node;
}

/** The meshes that draw a node now, its world matrix current. */
/** A node and everything linked below it: a parent named stands for its model (a dummy grouping one, as in Max). */
function withChildren(ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    // Children hidden by themselves (a Boolean's operands) stay out; the named nodes are taken as they are.
    // A note's marks linked under it aren't part of its model.
    for (const n of Object.values(model.doc.nodes)) if (n.parent && out.has(n.parent) && !out.has(n.id) && isShown(model.doc, n) && !n.note) (out.add(n.id), (grew = true));
  }
  return out;
}

/** The meshes a node draws itself, its world matrix current. */
function ownMeshes(id: string): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (const part of sceneView.partsOf(id)) {
    part.updateWorldMatrix(true, false);
    if ((part as THREE.Mesh).isMesh && (part as THREE.Mesh).geometry?.getAttribute("position")?.count) out.push(part as THREE.Mesh);
  }
  // What a placed scene or a host's generator draws hangs in the node's group, not among its parts: without it `measure`
  // and `look` said "nothing is drawn" of a room's placed furniture while the views showed it (2026-12-11).
  if (!out.length)
    sceneView.groupOf(id)?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible || !mesh.geometry?.getAttribute("position")?.count || nodeIdOf(mesh) !== id) return;
      mesh.updateWorldMatrix(true, false);
      out.push(mesh);
    });
  return out;
}

/**
 * The meshes a node stands for: its own; a group that draws nothing itself (a dummy, as in Max) stands for what is
 * linked below it. A parent that draws a surface is measured, checked and reported as that surface alone, so a gap to
 * its child isn't read as crossing and its children's numbers aren't counted twice (a review, 2026-12-09).
 */
function meshesOf(ref: string): THREE.Mesh[] {
  const id = nodeOf(ref).id;
  const own = ownMeshes(id);
  if (own.length) return own;
  const out: THREE.Mesh[] = [];
  for (const child of withChildren([id])) if (child !== id) out.push(...ownMeshes(child));
  return out;
}

function boundsOf(refs: string[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const r of refs) for (const m of meshesOf(r)) box.union(new THREE.Box3().setFromObject(m, true));
  if (box.isEmpty()) throw new Error(`Nothing of ${refs.join(", ")} is drawn.`);
  return box;
}

/** A box of the scene's axes as Max's: min, max, size and centre, rounded to show (`exact` for placing by it). */
function maxBox(box: THREE.Box3, exact = false) {
  const a = inMax(box.min), b = inMax(box.max);
  const min = a.map((v, k) => Math.min(v, b[k]!)) as Vec3, max = a.map((v, k) => Math.max(v, b[k]!)) as Vec3;
  const round = exact ? (v: Vec3) => v : mmv;
  return { min: round(min), max: round(max), size: round(max.map((v, k) => v - min[k]!) as Vec3), center: round(max.map((v, k) => (v + min[k]!) / 2) as Vec3) };
}

// ─── look ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Look {
  camera: THREE.Camera;
  width: number;
  height: number;
}
/** The last looks, by token, for view_point. */
const looks = new Map<string, Look>();
let lookCount = 0;

/** A clay matcap: grey, lit from the upper left, so form reads the same whatever the scene's lights. */
let clay: THREE.MeshMatcapMaterial | null = null;
function clayMaterial() {
  if (clay) return clay;
  const n = 128, data = new Uint8Array(n * n * 4);
  const light = new THREE.Vector3(-0.5, 0.6, 0.65).normalize();
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const nx = (x + 0.5) / n * 2 - 1, ny = (y + 0.5) / n * 2 - 1, r = nx * nx + ny * ny;
      const nz = Math.sqrt(Math.max(0, 1 - r));
      const d = Math.max(0, nx * light.x + ny * light.y + nz * light.z);
      const rim = Math.pow(1 - nz, 3) * 0.25;
      const v = Math.min(255, Math.round(255 * (0.16 + 0.62 * d + 0.22 * Math.pow(d, 24) + rim)));
      data.set([v, v, Math.min(255, v + 4), 255], 4 * (y * n + x));
    }
  const texture = new THREE.DataTexture(data, n, n);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return (clay = new THREE.MeshMatcapMaterial({ matcap: texture }));
}
let normalMaterial: THREE.MeshNormalMaterial | null = null;
let maskMaterial: THREE.MeshBasicMaterial | null = null;
/** `parts`: each object flat in its wire colour, unlit, to set against a parts map (a flat colour per part). */
const partMaterials = new Map<string, THREE.MeshBasicMaterial>();
const partMaterial = (color: string) => {
  let m = partMaterials.get(color);
  if (!m) partMaterials.set(color, (m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color) })));
  return m;
};
/** `depth`: grey by distance along the view, near white and far black, over the depth of what is shown (a depth map's). */
const depthNear = uniform(0);
const depthFar = uniform(1);
let depthMaterial: MeshBasicNodeMaterial | null = null;
function depthPass(): MeshBasicNodeMaterial {
  if (depthMaterial) return depthMaterial;
  depthMaterial = new MeshBasicNodeMaterial();
  const t = positionView.z.negate().sub(depthNear).div(depthFar.sub(depthNear).max(1e-6)).clamp(0, 1);
  // Written linear, so the picture's grey (after the sRGB step) runs evenly from white to black.
  depthMaterial.colorNode = vec3(float(1).sub(t).pow(2.2));
  return depthMaterial;
}

/** An image from an asset key, a URL or a data: URL, cropped to [x, y, w, h] in its pixels. */
async function imageFrom(source: string, crop?: number[]): Promise<{ bitmap: ImageBitmap; width: number; height: number }> {
  let blob: Blob;
  const kept = /^[0-9a-f]{64}$/.test(source) ? assetOf(source) : undefined;
  if (kept) blob = new Blob([kept.bytes as Uint8Array<ArrayBuffer>], { type: kept.type });
  else {
    // A file on this machine by its absolute path (a drive path on Windows, or one from /): the dev server serves it under /@fs/ when it is
    // in a folder it may read; a path drew nothing and said nothing before.
    const path = /^[a-zA-Z]:[\\/]/.test(source) || (source.startsWith("/") && !source.startsWith("/@") && !source.startsWith("//")) ? source.replaceAll("\\", "/") : null;
    const url = path ? `/@fs/${path.replace(/^\//, "")}` : source;
    let got: Response;
    try {
      got = await fetch(url);
    } catch (error) {
      throw new Error(`The reference ${source.slice(0, 120)} couldn't be read (${error instanceof Error ? error.message : String(error)}): give a data: URL, an https URL, or an image loaded with load_image.`);
    }
    if (!got.ok || !(got.headers.get("content-type") ?? "").startsWith("image/"))
      throw new Error(`The reference ${source.slice(0, 120)} ${got.ok ? "isn't an image" : `answered ${got.status}`}${path ? " (a file path is read through the dev server, which serves only folders it may read)" : ""}: give a data: URL, an https URL, or an image loaded with load_image.`);
    blob = await got.blob();
  }
  const whole = await createImageBitmap(blob);
  if (!crop || crop.length !== 4) return { bitmap: whole, width: whole.width, height: whole.height };
  const [x, y, w, h] = crop as [number, number, number, number];
  return { bitmap: await createImageBitmap(whole, x, y, w, h), width: w, height: h };
}

/** Where an image's luminance changes sharply: a mask of its edges (Sobel), for laying one outline over another. */
function edgesOf(img: ImageData, threshold: number): Uint8Array {
  const { width: w, height: h, data } = img;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * data[4 * i]! + 0.7152 * data[4 * i + 1]! + 0.0722 * data[4 * i + 2]!;
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const at = (dx: number, dy: number) => lum[(y + dy) * w + x + dx]!;
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      if (Math.hypot(gx, gy) > threshold) out[y * w + x] = 1;
    }
  return out;
}

const DEFAULT_BACKGROUND = "#3a3d42";
const linearToSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/** Draws the scene through a camera off screen, its own size, and reads it back as sRGB pixels. */
async function drawOffscreen(camera: THREE.Camera, width: number, height: number, shading: string, only: Set<THREE.Object3D> | null, background: string, lighting = "scene", bakeLook: BakeLook | null = null): Promise<ImageData> {
  // Just after a big rebuild the views may still be coming up: wait a moment rather than refuse (three
  // looks in a row were refused in 45 ms).
  for (let i = 0; i < 50 && !viewports.value; i++) await new Promise((r) => setTimeout(r, 100));
  const v = viewports.value;
  if (!v) throw new Error("The views aren't ready.");
  const renderer = v.renderer;
  const scene = v.scene;
  camera.layers.disableAll();
  camera.layers.enable(LAYER.content);
  if (shading === "wire" || shading === "clay+wire") camera.layers.enable(LAYER.edges);
  // Material swaps and isolation, put back after even when the draw throws.
  const restore: (() => void)[] = [];
  const override = shading === "clay" || shading === "clay+wire" ? clayMaterial() : shading === "normals" ? (normalMaterial ??= new THREE.MeshNormalMaterial()) : shading === "mask" ? (maskMaterial ??= new THREE.MeshBasicMaterial({ color: 0xffffff })) : shading === "depth" ? depthPass() : shading === "wire" ? null : undefined;
  // Parts: each mesh in its node's wire colour (per mesh, so not one override).
  const parts = shading === "parts";
  // Geometry only: the icons of lights and cameras (a sphere light's ball, a camera's cone) stay out, as they would
  // from a render.
  const geometry = new Set<THREE.Object3D>();
  // A note's marks are drawn as notes (`notes`), never as geometry: masks, edges and parts images have only the model.
  for (const n of Object.values(model.doc.nodes)) if (!sceneView.iconOf(n.id) && !n.note) for (const p of sceneView.partsOf(n.id)) geometry.add(p);
  // A host's reference (a set piece's surroundings, an asset's guides): drawn beside the scene, so seen too.
  scene.traverse((o) => o.userData.hostReference && geometry.add(o));
  // What a host's generator or a placed scene draws (generators.ts drawMeshes, and its edges): a room's placed furniture
  // came out of look as nothing while the views showed it (2026-12-11).
  scene.traverse((o) => {
    const id = o.userData.studioId as string | undefined;
    if ((o.userData.generatedBy || ((o as THREE.LineSegments).isLineSegments && o.parent?.children.some((s) => s.userData.generatedBy))) && !(id && sceneView.iconOf(id))) geometry.add(o);
  });
  scene.traverse((o) => {
    const drawable = (o as THREE.Mesh).isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints;
    if (drawable && o.visible && (!geometry.has(o) || (only && !only.has(o)))) {
      o.visible = false;
      restore.push(() => (o.visible = true));
    }
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && parts) {
      const id = nodeIdOf(mesh);
      const color = (id && model.doc.nodes[id]?.wireColor) || "#808080";
      const was = mesh.material;
      mesh.material = partMaterial(color);
      restore.push(() => (mesh.material = was));
      return;
    }
    if (!mesh.isMesh || override === undefined) return;
    const was = mesh.material;
    if (override === null) {
      // Wire alone: surfaces hidden, their edges drawn.
      if (mesh.visible) {
        mesh.visible = false;
        restore.push(() => (mesh.visible = true));
      }
      return;
    }
    mesh.material = override;
    restore.push(() => (mesh.material = was));
  });
  // Studio lighting: the scene's own lights and sky put aside for a neutral room, a soft key and a pale floor under what
  // is drawn, so a picture compares fairly with a product photo (drawn on black, a model reads darker than its photos).
  if (lighting === "studio") {
    const env = scene.environment;
    scene.environment = studioEnvironment() ?? env;
    restore.push(() => (scene.environment = env));
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight && o.visible) {
        o.visible = false;
        restore.push(() => (o.visible = true));
      }
    });
    const box = new THREE.Box3();
    for (const o of geometry) if (o.visible && (o as THREE.Mesh).isMesh && (!only || only.has(o))) box.expandByObject(o, true);
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const reach = Math.max(size.x, size.y, size.z) * 12;
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(reach, reach), new THREE.MeshStandardMaterial({ color: 0xd9d5ce, roughness: 0.92 }));
      floor.rotation.x = -Math.PI / 2;
      floor.position.set((box.min.x + box.max.x) / 2, box.min.y - size.y * 0.0005, (box.min.z + box.max.z) / 2);
      floor.layers.set(LAYER.content);
      const key = new THREE.DirectionalLight(0xffffff, 1.6);
      key.position.copy(box.getCenter(new THREE.Vector3()).add(new THREE.Vector3(-1, 1.6, 1.2).multiplyScalar(Math.max(size.x, size.y, size.z) * 3)));
      key.target.position.copy(box.getCenter(new THREE.Vector3()));
      key.layers.enableAll();
      scene.add(floor, key, key.target);
      restore.push(() => {
        scene.remove(floor, key, key.target);
        floor.geometry.dispose();
        (floor.material as THREE.Material).dispose();
        key.dispose();
      });
    }
  }
  // Depth runs over what is shown: its nearest and farthest points along the view.
  if (shading === "depth") {
    const box = new THREE.Box3();
    for (const o of geometry) if (o.visible && (o as THREE.Mesh).isMesh && (!only || only.has(o))) box.expandByObject(o, true);
    camera.updateMatrixWorld(true);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    let near = Infinity, far = -Infinity;
    if (!box.isEmpty())
      for (let i = 0; i < 8; i++) {
        const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        const d = corner.sub(eye).dot(ahead);
        near = Math.min(near, d);
        far = Math.max(far, d);
      }
    depthNear.value = Number.isFinite(near) ? Math.max(0, near) : 0;
    depthFar.value = Number.isFinite(far) ? far : 1;
  }
  // The scene's sky or dome stays behind a shaded look, as in the views; any other look gets its plain background.
  if (shading !== "shaded" || background !== DEFAULT_BACKGROUND || lighting === "studio") {
    const sky = scene.background;
    scene.background = null;
    restore.push(() => (scene.background = sky));
  }
  const target = new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 });
  const wasTarget = renderer.getRenderTarget();
  const wasClear = renderer.getClearColor(new THREE.Color());
  const wasAlpha = renderer.getClearAlpha();
  try {
    renderer.setRenderTarget(target);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
    renderer.setClearColor(new THREE.Color(background).convertSRGBToLinear(), 1);
    renderer.clear();
    // A bake's look (the views' shading menu's), swapped in for this draw alone.
    if (bakeLook) applyLook(bakeLook);
    try {
      renderer.render(scene, camera);
    } finally {
      if (bakeLook) applyLook(null);
    }
    const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Uint16Array | Float32Array;
    const img = new ImageData(width, height);
    const half = raw instanceof Uint16Array;
    // WebGPU reads rows from the top.
    for (let y = 0; y < height; y++) {
      const row = y;
      for (let x = 0; x < width; x++) {
        const s = 4 * (row * width + x), d = 4 * (y * width + x);
        for (let c = 0; c < 3; c++) {
          const lin = half ? THREE.DataUtils.fromHalfFloat(raw[s + c]!) : raw[s + c]!;
          img.data[d + c] = Math.round(255 * Math.min(1, Math.max(0, linearToSrgb(lin))));
        }
        img.data[d + 3] = 255;
      }
    }
    return img;
  } finally {
    renderer.setRenderTarget(wasTarget);
    renderer.setClearColor(wasClear, wasAlpha);
    target.dispose();
    for (const r of restore.reverse()) r();
    v.render();
  }
}

/** The camera a look asks for: a scene camera by name, a view, or one placed by eye and target, or fitted to objects. */
function cameraFor(a: Record<string, unknown>, aspect: number): { camera: THREE.Camera; note: Record<string, unknown> } {
  // A named side (front, right, top…) is that direction, orthographic, fitted to what is shown: copying the user's view
  // of that kind framed whatever they last looked at (agents on the camera and the espresso machine, 2026-12-08), and
  // "right" wasn't a view at all. A scene camera of that name still wins.
  const SIDES: Record<string, Vec3> = { front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] };
  const side = typeof a.camera === "string" ? SIDES[a.camera.toLowerCase()] : undefined;
  if (side && !Object.values(model.doc.nodes).some((n) => n.name === a.camera)) {
    const vertical = side[2] !== 0;
    a = { ...a, camera: undefined, from: side, ortho: a.ortho ?? true, ...(vertical && a.up === undefined ? { up: [0, 1, 0] } : {}) };
  }
  const fov = typeof a.fov === "number" ? a.fov : 30;
  const ortho = a.ortho === true;
  const make = () => (ortho ? new THREE.OrthographicCamera() : new THREE.PerspectiveCamera(fov, aspect, 0.001, 1000));
  if (typeof a.camera === "string") {
    const v = viewports.value;
    const view = v?.views.find((w) => w.kind === a.camera);
    let source: THREE.Camera | undefined = view?.camera;
    if (!source) {
      const node = nodeOf(a.camera);
      const object = node.object ? model.doc.objects[node.object] : undefined;
      const space = sceneView.groupOf(node.id)?.children[0];
      if (object?.base.kind === "camera" && space) {
        // A camera node draws no three.js camera of its own: one made from its place (its object space looks down −Z, as cameraViews.ts reads it) and its lens,
        // whose FOV is across the frame, as Max's.
        space.updateWorldMatrix(true, false);
        const made = new THREE.PerspectiveCamera(30, aspect, 0.01, 10000);
        space.matrixWorld.decompose(made.position, made.quaternion, new THREE.Vector3());
        const across = THREE.MathUtils.degToRad(cameraFov(object.base.params));
        made.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(across / 2) / aspect));
        made.updateProjectionMatrix();
        made.updateMatrixWorld(true);
        return { camera: made, note: { camera: node.name, eye: mmv(inMax(made.position)) } };
      }
    }
    if (!source) throw new Error(`${a.camera} is neither a view nor a camera.`);
    source.updateWorldMatrix(true, false);
    const camera = source.clone();
    camera.matrixWorld.copy(source.matrixWorld);
    camera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale);
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      (camera as THREE.PerspectiveCamera).aspect = aspect;
      (camera as THREE.PerspectiveCamera).updateProjectionMatrix();
    }
    else if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const o = camera as THREE.OrthographicCamera;
      const h = (o.top - o.bottom) / o.zoom;
      Object.assign(o, { left: (-h * aspect) / 2, right: (h * aspect) / 2, top: h / 2, bottom: -h / 2, zoom: 1 });
      o.updateProjectionMatrix();
    }
    return { camera, note: { camera: a.camera } };
  }
  const camera = make();
  const up = inScene(vec(a.up, [0, 0, 1])!);
  let target: THREE.Vector3, eye: THREE.Vector3, viewHeight: number;
  // An empty `fit`, or no camera, eye or fit at all, frames everything shown (`fit: []` framed an
  // arbitrary corner).
  const fitAll = (Array.isArray(a.fit) && !a.fit.length) || (a.fit === undefined && a.eye === undefined && a.target === undefined);
  // Everything shown, or with `only` those objects alone (they are all the picture holds).
  const fit = fitAll ? (Array.isArray(a.only) && a.only.length ? (a.only as string[]) : shownSurfaces()) : Array.isArray(a.fit) ? (a.fit as string[]) : [];
  if (fit.length) {
    // Fitted: the objects' box seen from `from`, filling the frame with `margin` (a fraction) round it.
    const box = boundsOf(fit);
    const from = inScene(vec(a.from, [0, -1, 0])!).normalize();
    target = box.getCenter(new THREE.Vector3());
    const margin = typeof a.margin === "number" ? a.margin : 0.05;
    // The box's extent across the view: its corners on the view's own axes.
    const look = new THREE.Matrix4().lookAt(from.clone(), new THREE.Vector3(), up);
    const right = new THREE.Vector3().setFromMatrixColumn(look, 0), upv = new THREE.Vector3().setFromMatrixColumn(look, 1);
    let w = 0, h = 0, depth = 0;
    for (let k = 0; k < 8; k++) {
      const c = new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).sub(target);
      w = Math.max(w, Math.abs(c.dot(right)) * 2);
      h = Math.max(h, Math.abs(c.dot(upv)) * 2);
      depth = Math.max(depth, Math.abs(c.dot(from)));
    }
    viewHeight = Math.max(h, w / aspect) * (1 + 2 * margin);
    const distance = ortho ? depth + 1 : depth + viewHeight / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
    eye = target.clone().addScaledVector(from, distance);
  } else {
    eye = inScene(vec(a.eye, [0.6, -0.9, 0.5])!);
    target = inScene(vec(a.target, [0, 0, 0.2])!);
    viewHeight = typeof a.height === "number" ? a.height : 2 * eye.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  }
  camera.position.copy(eye);
  camera.up.copy(up);
  camera.lookAt(target);
  if (ortho) {
    const o = camera as THREE.OrthographicCamera;
    Object.assign(o, { left: (-viewHeight * aspect) / 2, right: (viewHeight * aspect) / 2, top: viewHeight / 2, bottom: -viewHeight / 2, near: 0.001, far: 1000 });
    o.updateProjectionMatrix();
  }
  camera.updateMatrixWorld(true);
  return { camera, note: { eye: mmv(inMax(eye)), target: mmv(inMax(target)), ...(ortho ? { ortho: true, viewHeight: mm(viewHeight) } : { fov }) } };
}

async function look(a: Record<string, unknown>) {
  // A camera from match_camera, passed whole as `look` (its eye, target, up, fov and aspect), as its description says;
  // it was read nowhere, so the frame fell back to everything shown (a review, 2026-12-09).
  if (a.look && typeof a.look === "object") a = { ...(a.look as Record<string, unknown>), ...a, look: undefined };
  const ref = a.reference as { image?: string; crop?: number[]; opacity?: number; mode?: string; threshold?: number } | undefined;
  const reference = ref?.image ? await imageFrom(ref.image, ref.crop) : null;
  const longest = typeof a.size === "number" ? Math.min(2048, Math.max(64, a.size)) : 900;
  const aspect = reference ? reference.width / reference.height : typeof a.aspect === "number" ? a.aspect : 4 / 3;
  const width = Math.round(aspect >= 1 ? longest : longest * aspect), height = Math.round(aspect >= 1 ? longest / aspect : longest);
  const { camera, note } = cameraFor(a, width / height);
  const shading = typeof a.shading === "string" ? a.shading : "shaded";
  let only: Set<THREE.Object3D> | null = null;
  if (Array.isArray(a.only) && a.only.length) {
    only = new Set();
    // A parent named brings its children (a dummy grouping a model shows the model).
    for (const id of withChildren((a.only as string[]).map((r) => nodeOf(r).id))) {
      for (const p of sceneView.partsOf(id)) only.add(p);
      // And what a placed scene or a generator draws for it, with its edges.
      sceneView.groupOf(id)?.traverse((o) => nodeIdOf(o) === id && (o.userData.generatedBy || (o as THREE.LineSegments).isLineSegments) && only!.add(o));
    }
  }
  const lighting = a.lighting === "studio" ? "studio" : "scene";
  const background = typeof a.background === "string" ? a.background : shading === "mask" || shading === "depth" || shading === "parts" ? "#000000" : lighting === "studio" ? "#d4d0ca" : DEFAULT_BACKGROUND;
  const bakeLook = (["baked", "bakedLight", "occlusion", "complete"] as const).find((l) => l === a.bake) ?? null;
  const unready = materialsUnready(await materialsSettled(10_000));
  const drawn = await drawOffscreen(camera, width, height, shading, only, background, lighting, bakeLook);
  const image = imageStats(drawn, shading);
  const canvas = new OffscreenCanvas(reference && ref?.mode === "side" ? width * 2 : width, height);
  const ctx = canvas.getContext("2d")!;
  ctx.putImageData(drawn, 0, 0);
  const mode = reference ? (ref?.mode ?? "edges") : null;
  if (reference) {
    if (mode === "side") ctx.drawImage(reference.bitmap, width, 0, width, height);
    else if (mode === "blend" || mode === "difference") {
      ctx.globalAlpha = mode === "blend" ? (ref?.opacity ?? 0.5) : 1;
      ctx.globalCompositeOperation = mode === "difference" ? "difference" : "source-over";
      ctx.drawImage(reference.bitmap, 0, 0, width, height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    } else {
      // Edges: the reference's outlines in magenta over the model's in cyan, where they meet white; the model faint below.
      const refCanvas = new OffscreenCanvas(width, height);
      const rc = refCanvas.getContext("2d")!;
      rc.drawImage(reference.bitmap, 0, 0, width, height);
      const threshold = ref?.threshold ?? 60;
      const theirs = edgesOf(rc.getImageData(0, 0, width, height), threshold);
      const ours = edgesOf(drawn, threshold);
      const out = ctx.getImageData(0, 0, width, height);
      for (let i = 0; i < width * height; i++) {
        const d = 4 * i;
        for (let c = 0; c < 3; c++) out.data[d + c] = Math.round(out.data[d + c]! * 0.35);
        const t = theirs[i], o = ours[i];
        if (t && o) out.data.set([255, 255, 255], d);
        else if (t) out.data.set([255, 40, 200], d);
        else if (o) out.data.set([40, 220, 255], d);
      }
      ctx.putImageData(out, 0, 0);
    }
  }
  // An Edit Poly's parts numbered where they are (3dsmax-mcp's inspect_mesh capture): which index is which, for a pick
  // by `ids`. Only parts facing the camera, at most `max` (300).
  const lab = a.labels as { node?: string; modifier?: string; level?: string; ids?: number[]; max?: number } | undefined;
  if (lab?.node) {
    const p = polyAt(lab.node, lab.modifier);
    const t = topologyOf(p.mesh);
    const level = (lab.level ?? "polygon") as PolyLevel;
    const at = (i: number) => new THREE.Vector3(p.mesh.positions[3 * i], p.mesh.positions[3 * i + 1], p.mesh.positions[3 * i + 2]).applyMatrix4(p.space);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera;
    const back = camera.getWorldDirection(new THREE.Vector3()).negate();
    const facesCamera = (k: number) => {
      const poly = p.mesh.polygons[k]!;
      const pts = poly.map(at);
      const n = new THREE.Vector3();
      for (let c = 0; c < pts.length; c++) {
        const u = pts[c]!, w = pts[(c + 1) % pts.length]!;
        n.x += (u.y - w.y) * (u.z + w.z);
        n.y += (u.z - w.z) * (u.x + w.x);
        n.z += (u.x - w.x) * (u.y + w.y);
      }
      return n.dot(ortho ? back : eye.clone().sub(pts[0]!)) > 0;
    };
    const parts = lab.ids ?? [...allAt(p.mesh, t, level)];
    const shown: [number, THREE.Vector3][] = [];
    for (const k of parts) {
      const verts = level === "vertex" ? [k] : level === "edge" || level === "border" ? t.edges[k] : p.mesh.polygons[k];
      if (!verts) continue;
      const near = level === "vertex" ? t.vertexPolygons[k]! : level === "edge" || level === "border" ? t.edgePolygons[k]! : [k];
      if (!near.some(facesCamera)) continue;
      const mid = verts.map(at).reduce((m, v) => m.add(v), new THREE.Vector3()).multiplyScalar(1 / verts.length);
      shown.push([k, mid]);
      if (shown.length >= (lab.max ?? 300)) break;
    }
    ctx.font = "bold 11px sans-serif";
    ctx.textAlign = "center";
    for (const [k, mid] of shown) {
      const q = mid.project(camera);
      const x = ((q.x + 1) / 2) * width, y = ((1 - q.y) / 2) * height;
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(x - 11, y - 7, 22, 13);
      ctx.fillStyle = level === "vertex" ? "#7dff9a" : level === "polygon" || level === "element" ? "#ffd166" : "#7cc8ff";
      ctx.fillText(String(k), x, y + 4);
    }
    ctx.textAlign = "start";
  }
  // Labels at points the caller names, so it can tell which corner is which.
  const marks = Array.isArray(a.marks) ? (a.marks as { at: Vec3; label?: string }[]) : [];
  ctx.font = "12px sans-serif";
  for (const m of marks) {
    const p = inScene(m.at).project(camera);
    const x = ((p.x + 1) / 2) * width, y = ((1 - p.y) / 2) * height;
    ctx.fillStyle = "#ffdd00";
    ctx.fillRect(x - 2, y - 2, 5, 5);
    if (m.label) ctx.fillText(m.label, x + 5, y - 4);
  }
  // The scene's notes over the image: all those shown, or the ones named.
  if (a.notes) note.notesDrawn = drawNotesOnCanvas(ctx, camera, width, height, Array.isArray(a.notes) ? (a.notes as string[]) : undefined, true);
  const token = `look${++lookCount}`;
  looks.set(token, { camera, width, height });
  if (looks.size > 12) looks.delete(looks.keys().next().value!);
  const png = await canvas.convertToBlob({ type: "image/png" });
  const data = btoa(Array.from(new Uint8Array(await png.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  const caption: Record<string, unknown> = { view: token, size: [width, height], shading, ...note, image: image.stats, ...(image.warning && { warning: image.warning }) };
  // The view's height is in the scene's units: through metres to millimetres.
  if (note.ortho) caption.pixelsPerMm = mm(height / ((note.viewHeight as number) * metresPerUnit(model.doc) * 1000));
  if (unready) caption.warning = `${unready} Look again in a moment.${typeof caption.warning === "string" ? ` ${caption.warning}` : ""}`;
  if (mode) caption.reference = mode === "edges" ? "edges: reference magenta, model cyan, both white" : mode;
  return { content: [{ type: "text" as const, text: JSON.stringify(caption) }, { type: "image" as const, mimeType: "image/png", data }] };
}

/** What a picture taken now lacks, said; empty when the materials are whole. */
export function materialsUnready({ images, compiling, arriving = [] }: { images: number; compiling: number; arriving?: string[] }): string {
  const parts = [...arriving, images && `${images} ${images === 1 ? "image hasn't" : "images haven't"} loaded`, compiling && `${compiling} ${compiling === 1 ? "material is" : "materials are"} still compiling`].filter(Boolean);
  return parts.length ? `${parts.join(" and ")}: those surfaces may be blank, or as they were, here.` : "";
}

/**
 * What an image holds, in numbers, so an agent knows when it shows nothing it can judge: its mean
 * light (0 to 1), the share of pixels blown out and black, and the share that is more than the background. A lost GPU
 * device, a camera inside a wall or a light far too strong drew black or white views an agent read as a model, and the
 * person noticed first.
 */
function imageStats(data: ImageData, shading: string): { stats: { meanLight: number; blownOut: number; black: number; drawn: number }; warning?: string } {
  const d = data.data;
  // The background as drawn, from the corners where three of four agree: the colour asked for comes out otherwise once
  // colour managed (#3a3d42 drew far darker).
  const corner = (x: number, y: number) => [0, 1, 2].map((c) => d[4 * (y * data.width + x) + c]!);
  const corners = [corner(0, 0), corner(data.width - 1, 0), corner(0, data.height - 1), corner(data.width - 1, data.height - 1)];
  const same = (a: number[], b: number[]) => a.every((v, c) => Math.abs(v - b[c]!) <= 3);
  const bg = corners.find((c) => corners.filter((o) => same(c, o)).length >= 3) ?? [-999, -999, -999];
  const n = d.length / 4;
  let light = 0, blown = 0, black = 0, drawn = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    light += y;
    if (r >= 250 && g >= 250 && b >= 250) blown++;
    if (y <= 4) black++;
    if (Math.abs(r - bg[0]!) > 3 || Math.abs(g - bg[1]!) > 3 || Math.abs(b - bg[2]!) > 3) drawn++;
  }
  const share = (k: number) => Math.round((k / n) * 1000) / 1000;
  const stats = { meanLight: Math.round((light / n / 255) * 1000) / 1000, blownOut: share(blown), black: share(black), drawn: share(drawn) };
  const warning =
    stats.drawn < 0.002
      ? "Nothing but the background is drawn: the camera may look away from the objects or sit inside one, or the views may have lost their GPU device."
      : stats.black > 0.97 && shading !== "mask" && shading !== "depth" && shading !== "parts"
        ? "The image is nearly all black: no light reaches what is in view, or the views lost their GPU device."
        : stats.blownOut > 0.5
          ? "Over half the image is blown out to white: the light or exposure is far too high."
          : undefined;
  return { stats, ...(warning && { warning }) };
}

// ─── match_camera ────────────────────────────────────────────────────────────────────────────────────────────────

async function cameraMatchTool(a: Record<string, unknown>) {
  const raw = Array.isArray(a.points) ? (a.points as { pixel?: unknown; at?: unknown }[]) : [];
  const points = raw.map((p, i) => {
    const px = Array.isArray(p.pixel) && p.pixel.length === 2 && p.pixel.every((n) => typeof n === "number") ? (p.pixel as [number, number]) : null;
    const at = vec(p.at);
    if (!px || !at) throw new Error(`Point ${i + 1} needs pixel [x, y] and at [x, y, z].`);
    return { pixel: px, at: inScene(at) };
  });
  let width: number, height: number;
  if (Array.isArray(a.size) && a.size.length === 2) [width, height] = a.size as [number, number];
  else if (typeof a.image === "string") ({ width, height } = await imageFrom(a.image));
  else throw new Error("Say the photo's size [width, height] in pixels, or give the image.");
  const m = matchCamera(points, width, height, inScene([0, 0, 1]).normalize());
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(m.quaternion);
  const centroid = points.reduce((s, p) => s.add(p.at), new THREE.Vector3()).multiplyScalar(1 / points.length);
  const target = m.eye.clone().addScaledVector(forward, Math.max(centroid.clone().sub(m.eye).dot(forward), 1e-3));
  const upv = new THREE.Vector3(0, 1, 0).applyQuaternion(m.quaternion);
  const camera = new THREE.PerspectiveCamera(m.fov, width / height, 0.001, 10000);
  camera.position.copy(m.eye);
  camera.quaternion.copy(m.quaternion);
  camera.updateMatrixWorld(true);
  const token = `look${++lookCount}`;
  looks.set(token, { camera, width, height });
  if (looks.size > 12) looks.delete(looks.keys().next().value!);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    view: token,
    look: { eye: mmv(inMax(m.eye)), target: mmv(inMax(target)), up: mmv(inMax(upv)), fov: Math.round(m.fov * 100) / 100, aspect: Math.round((width / height) * 10000) / 10000 },
    rmsPx: round(m.rms),
    errorsPx: m.errors.map(round),
    ...(m.rms > Math.max(width, height) * 0.01 && { note: "Over 1% of the photo off: check the pairs with the largest errors (a wrong corner, a mirrored side), or the model's proportions." }),
  };
}

// ─── view_point ──────────────────────────────────────────────────────────────────────────────────────────────────

function viewPoint(a: Record<string, unknown>) {
  const seen = looks.get(String(a.view));
  if (!seen) throw new Error(`No look ${String(a.view)} is kept: look again (the last 12 are kept).`);
  const { camera, width, height } = seen;
  const out: Record<string, unknown> = { view: a.view };
  if (Array.isArray(a.project))
    out.project = (a.project as Vec3[]).map((p) => {
      const at = inScene(p);
      const toward = at.clone().applyMatrix4(camera.matrixWorldInverse);
      const n = at.clone().project(camera);
      return { at: p, pixel: [Math.round(((n.x + 1) / 2) * width * 10) / 10, Math.round(((1 - n.y) / 2) * height * 10) / 10], inFront: toward.z < 0 };
    });
  if (Array.isArray(a.pick)) {
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(LAYER.content);
    // The objects' surfaces only: not the icons of lights and cameras, nor overlays.
    const surfaces: THREE.Object3D[] = [];
    const owner = new Map<THREE.Object3D, string>();
    for (const n of Object.values(model.doc.nodes))
      if (!sceneView.iconOf(n.id))
        for (const part of sceneView.partsOf(n.id))
          if ((part as THREE.Mesh).isMesh && visibleUp(part)) {
            surfaces.push(part);
            owner.set(part, n.name);
          }
    out.pick = (a.pick as [number, number][]).map(([x, y]) => {
      raycaster.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, 1 - (y / height) * 2), camera);
      const hit = raycaster.intersectObjects(surfaces, false)[0];
      if (!hit) return { pixel: [x, y], hit: null };
      const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
      return { pixel: [x, y], node: owner.get(hit.object) ?? null, point: mmv(inMax(hit.point)), normal: normal ? inMax(normal).map((v) => Math.round(v * 1000) / 1000) : null, distance: mm(hit.distance) };
    });
  }
  return out;
}

const visibleUp = (o: THREE.Object3D | null): boolean => {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
};

// ─── measure, mesh_check ─────────────────────────────────────────────────────────────────────────────────────────

/** A mesh's triangles in the world, Max's axes: a flat list of 9 numbers each. */
function trianglesInMax(mesh: THREE.Mesh): Float32Array {
  const g = mesh.geometry, pos = g.getAttribute("position"), index = g.index;
  const count = index ? index.count : pos.count;
  const out = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let k = 0; k < count; k++) {
    v.fromBufferAttribute(pos, index ? index.getX(k) : k).applyMatrix4(mesh.matrixWorld);
    out.set(inMax(v), 3 * k);
  }
  return out;
}

/**
 * A mesh's corners in the world, as a flat list of 3 numbers each (three.js's axes: the turn to Max's is a rotation, so
 * it changes no sign, area or volume), and its triangles' corner indices into it.
 */
function worldCorners(mesh: THREE.Mesh): { at: Float64Array; corners: ArrayLike<number>; triangles: number } {
  const g = mesh.geometry, pos = g.getAttribute("position"), e = mesh.matrixWorld.elements;
  const at = new Float64Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    at[3 * i] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    at[3 * i + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    at[3 * i + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
  }
  // Unindexed: corner k is vertex k.
  let corners: ArrayLike<number>;
  if (g.index) corners = g.index.array;
  else {
    const own = new Uint32Array(pos.count);
    for (let k = 0; k < own.length; k++) own[k] = k;
    corners = own;
  }
  return { at, corners, triangles: Math.floor((g.index ? g.index.count : pos.count) / 3) };
}

/**
 * The volume a mesh encloses, in the scene's units cubed, signed: negative when its faces face in (a mirrored node's
 * winding counted as drawn, front faces flipped). Meaningful when closed.
 */
function signedVolume(mesh: THREE.Mesh): number {
  const { at, corners, triangles } = worldCorners(mesh);
  let v = 0;
  for (let f = 0; f < triangles; f++) {
    const a = 3 * corners[3 * f]!, b = 3 * corners[3 * f + 1]!, c = 3 * corners[3 * f + 2]!;
    v += at[a]! * (at[b + 1]! * at[c + 2]! - at[b + 2]! * at[c + 1]!) - at[a + 1]! * (at[b]! * at[c + 2]! - at[b + 2]! * at[c]!) + at[a + 2]! * (at[b]! * at[c + 1]! - at[b + 1]! * at[c]!);
  }
  return (mesh.matrixWorld.determinant() < 0 ? -v : v) / 6;
}

/** The volume a node's drawn surfaces enclose, in the scene's units cubed: signed, negative for a surface facing in. */
function volumeOf(ref: string): number {
  return meshesOf(ref).reduce((v, mesh) => v + signedVolume(mesh), 0);
}

/** Where a plane across one of Max's axes cuts the objects: outlines in the plane's other two axes, joined end to end. */
function section(refs: string[], axis: "x" | "y" | "z", at: number) {
  const a = { x: 0, y: 1, z: 2 }[axis];
  const [u, w] = [0, 1, 2].filter((k) => k !== a) as [number, number];
  const lines: number[][][] = [];
  for (const r of refs)
    for (const mesh of meshesOf(r)) {
      const t = trianglesInMax(mesh);
      const segments: [number, number, number, number][] = [];
      for (let k = 0; k < t.length; k += 9) {
        const pts: [number, number][] = [];
        for (let e = 0; e < 3; e++) {
          const p = 3 * e, q = 3 * ((e + 1) % 3);
          const dp = t[k + p + a]! - at, dq = t[k + q + a]! - at;
          if ((dp < 0) === (dq < 0) || dp === dq) continue;
          const s = dp / (dp - dq);
          pts.push([t[k + p + u]! + s * (t[k + q + u]! - t[k + p + u]!), t[k + p + w]! + s * (t[k + q + w]! - t[k + p + w]!)]);
        }
        // A triangle touching the plane at one corner gives that corner twice: no segment (a Loft's rings on
        // the plane gave stray two-point outlines).
        if (pts.length === 2 && Math.hypot(pts[0]![0] - pts[1]![0], pts[0]![1] - pts[1]![1]) > 1e-7) segments.push([pts[0]![0], pts[0]![1], pts[1]![0], pts[1]![1]]);
      }
      // Joined where ends meet (to 0.05 mm), then straight runs thinned to their ends.
      const key = (x: number, y: number) => `${Math.round(x * 20000)},${Math.round(y * 20000)}`;
      const ends = new Map<string, number[]>();
      segments.forEach((s, i) => {
        for (const k of [key(s[0], s[1]), key(s[2], s[3])]) (ends.get(k) ?? ends.set(k, []).get(k)!).push(i);
      });
      const used = new Set<number>();
      for (let i = 0; i < segments.length; i++) {
        if (used.has(i)) continue;
        used.add(i);
        const s = segments[i]!;
        const chain: number[][] = [[s[0], s[1]], [s[2], s[3]]];
        for (const forward of [true, false])
          for (;;) {
            const tip = forward ? chain[chain.length - 1]! : chain[0]!;
            const next = (ends.get(key(tip[0]!, tip[1]!)) ?? []).find((j) => !used.has(j));
            if (next === undefined) break;
            used.add(next);
            const n = segments[next]!;
            const far = key(n[0], n[1]) === key(tip[0]!, tip[1]!) ? [n[2], n[3]] : [n[0], n[1]];
            if (forward) chain.push(far);
            else chain.unshift(far);
          }
        const thin = chain.filter((p, k) => {
          if (k === 0 || k === chain.length - 1) return true;
          const [x0, y0] = chain[k - 1]!, [x2, y2] = chain[k + 1]!;
          const cross = (p[0]! - x0!) * (y2! - y0!) - (p[1]! - y0!) * (x2! - x0!);
          return Math.abs(cross) / Math.max(1e-9, Math.hypot(x2! - x0!, y2! - y0!)) > 0.00005;
        });
        lines.push(thin.map((p) => [mm(p[0]!), mm(p[1]!)]));
      }
    }
  return { axis, at, axes: ["xyz"[u], "xyz"[w]], outlines: lines };
}

const triangleCount = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

/**
 * A drawn geometry as gaps read it: its positions (shared) and a copy of its index, without its material groups, made once and kept,
 * with a bounds tree of one root. three-mesh-bvh (0.10.1) measures toward the other tree with a box left over from its
 * last query when a root of the first is a single leaf, as each material group of a box is (two triangles): a box 5 mm off
 * a sphere read 0.505 after a query on the sphere (reported upstream: gkjohnson/three-mesh-bvh#1055; drop this copy once fixed).
 */
const gapGeometries = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
function gapGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const kept = gapGeometries.get(geometry);
  if (kept) return kept;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", geometry.getAttribute("position"));
  // Its own index: building a tree reorders the index in place, and the drawn geometry's own tree (the views') reads it.
  if (geometry.index) g.setIndex(geometry.index.clone());
  gapGeometries.set(geometry, g);
  return g;
}
function boundsTreeOf(geometry: THREE.BufferGeometry): MeshBVH {
  const g = geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH };
  return (g.boundsTree ??= new MeshBVH(geometry));
}

/**
 * The closest two objects' surfaces come. Two that cross are found by an intersection test first, and the search stops
 * at the first contact: touching surfaces (two cushions of 90,000 triangles pressed together)
 * left the search nothing to rule out, and the page answered nothing for two minutes.
 */
function closestGap(aRef: string, bRef: string) {
  let best: { distance: number; a: Vec3; b: Vec3 } | null = null;
  for (const ma of meshesOf(aRef))
    for (const mb of meshesOf(bRef)) {
      // The one with more triangles leads. The other has a tree too, or every one of its triangles is tested against the
      // first; unless it has ten or fewer (a tree's leaf, as the fault above wants avoided), when it is read whole.
      const swap = triangleCount(mb.geometry) > triangleCount(ma.geometry);
      const [m1, m2] = swap ? [mb, ma] : [ma, mb];
      const g1 = gapGeometry(m1.geometry), g2 = gapGeometry(m2.geometry);
      const bvh = boundsTreeOf(g1);
      if (triangleCount(g2) > 10) boundsTreeOf(g2);
      const to1 = new THREE.Matrix4().copy(m1.matrixWorld).invert().multiply(m2.matrixWorld);
      if (bvh.intersectsGeometry(g2, to1)) return { between: [aRef, bRef], distance: 0, note: "crossing: the surfaces pass through each other" };
      const t1 = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 } as never, t2 = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 } as never;
      // Stops at the first contact closer than a micron of the scene: touching is the answer, wherever it is.
      const hit = bvh.closestPointToGeometry(g2, to1, t1, t2, 1e-6) as { distance: number } | null;
      if (!hit) continue;
      const p1 = (t1 as { point: THREE.Vector3 }).point.clone().applyMatrix4(m1.matrixWorld);
      // The other geometry's point comes back in its own frame.
      const p2 = (t2 as { point: THREE.Vector3 }).point.clone().applyMatrix4(m2.matrixWorld);
      const [pa, pb] = swap ? [p2, p1] : [p1, p2];
      const distance = pa.distanceTo(pb);
      if (!best || distance < best.distance) best = { distance, a: mmv(inMax(pa)), b: mmv(inMax(pb)) };
    }
  return best && { between: [aRef, bRef], distance: mm(best.distance), ...(best.distance < 1e-6 && { note: "touching or crossing" }), at: [best.a, best.b] };
}

// ─── place ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Edge = "min" | "center" | "max";
const AXIS = { x: 0, y: 1, z: 2 } as const;

/**
 * Moves an object by its drawn box against another's, or against a value (2026-12-07): an
 * agent says "on the table", "flush with the wall's left side", instead of computing coordinates. Max's axes, the scene's units.
 * The move is in the world; for an object linked under another, it is taken into the parent's space. One undo step.
 */
function place(a: Record<string, unknown>) {
  const node = nodeOf(String(a.node));
  // Exact boxes: rounded ones left a hairline gap or overlap, and a union after it two shells (a review, 2026-12-07).
  const box = maxBox(boundsOf([node.id]), true);
  const edgeOf = (b: ReturnType<typeof maxBox>, axis: 0 | 1 | 2, edge: Edge) => (edge === "min" ? b.min[axis] : edge === "max" ? b.max[axis] : b.center[axis]);
  const delta: Vec3 = [0, 0, 0];
  const rules: { axis: "x" | "y" | "z"; edge?: Edge; to?: string; toEdge?: Edge; value?: number; gap?: number }[] = [];
  if (typeof a.on === "string") {
    // Resting on top: its bottom on the other's top, and over its middle when asked.
    rules.push({ axis: "z", edge: "min", to: a.on, toEdge: "max", gap: typeof a.gap === "number" ? a.gap : 0 });
    if (a.centered === true)
      rules.push({ axis: "x", edge: "center", to: a.on, toEdge: "center" }, { axis: "y", edge: "center", to: a.on, toEdge: "center" });
  }
  for (const r of (Array.isArray(a.align) ? a.align : []) as typeof rules) rules.push(r);
  if (!rules.length) throw new Error("Say where: `on` another object, or `align` rules ({ axis, edge, to?, toEdge?, value?, gap? }).");
  for (const r of rules) {
    const axis = AXIS[r.axis];
    if (axis === undefined) throw new Error(`An axis is x, y or z, not ${String(r.axis)}.`);
    const edge = r.edge ?? "center";
    let target: number;
    if (r.to !== undefined) {
      const other = nodeOf(String(r.to));
      if (other.id === node.id) throw new Error("An object can't be placed against itself.");
      target = edgeOf(maxBox(boundsOf([other.id]), true), axis, r.toEdge ?? edge);
    } else if (typeof r.value === "number") target = r.value;
    else throw new Error(`Each rule says \`to\` (an object) or \`value\` (a coordinate), for ${r.axis}.`);
    // A gap holds it off what it meets: its min against the other's max goes further up the axis, its max against the
    // other's min further down. Between like edges (flush) or against a value, there is nothing to hold off.
    const gap = typeof r.gap === "number" ? r.gap : 0;
    const toEdge = r.toEdge ?? edge;
    const sign = r.to !== undefined && edge === "min" && toEdge === "max" ? 1 : r.to !== undefined && edge === "max" && toEdge === "min" ? -1 : 0;
    delta[axis] = target + gap * sign - edgeOf(box, axis, edge);
  }
  // The world's move, into the parent's space (a linked object's position is its parent's).
  const world = inScene(delta);
  const parent = node.parent ? sceneView.groupOf(node.parent) : undefined;
  if (parent) {
    parent.updateWorldMatrix(true, false);
    world.applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent.matrixWorld.clone().invert()));
  }
  const p = node.transform.position;
  model.transact("Place", () => model.set(`node:${node.id}/transform/position`, [p[0] + world.x, p[1] + world.y, p[2] + world.z]));
  return { node: node.name, moved: mmv(delta) };
}

function measure(a: Record<string, unknown>) {
  // Nothing named and nothing else asked: everything shown, as `look` frames it (the camera agents listed names first).
  const named = Array.isArray(a.nodes) && a.nodes.length > 0;
  const refs = (named ? a.nodes : a.section === undefined && a.gap === undefined ? shownSurfaces() : []) as string[];
  const out: Record<string, unknown> = { axes: "Max (Z up)", units: unitsOf(model.doc) };
  if (refs.length)
    out.objects = refs.map((r) => {
      const meshes = meshesOf(r);
      const triangles = meshes.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute("position").count) / 3, 0);
      // One that draws no surface (a Loft's profile left shown, a light) is said, not an error that loses the others
      // (a checker stopped on a shown profile).
      if (!meshes.length) return { node: nodeOf(r).name, drawn: isShape(nodeOf(r).id) ? "lines" : "nothing", triangles: 0 };
      return { node: nodeOf(r).name, ...maxBox(boundsOf([r])), triangles, volume: +volumeOf(r).toPrecision(6) };
    });
  const s = a.section as { axis?: string; at?: number; nodes?: string[] } | undefined;
  // A section names its objects, or takes those measured, or else everything shown (in testing, a section with none came back empty).
  if (s && (s.axis === "x" || s.axis === "y" || s.axis === "z") && typeof s.at === "number") out.section = section(s.nodes?.length ? s.nodes : refs.length ? refs : shownSurfaces(), s.axis, s.at);
  if (Array.isArray(a.gap) && a.gap.length === 2) out.gap = closestGap(String(a.gap[0]), String(a.gap[1]));
  return out;
}

/** What one mesh's check found: counts, up to six places of each, and the numbers of its shape. */
interface MeshFacts {
  triangles: number;
  openEdges: number;
  nonManifoldEdges: number;
  flippedEdges: number;
  touchingEdges: number;
  degenerate: number;
  slivers: number;
  sliversOnBends: number;
  insideOut: number;
  /** No open, unbalanced or flipped edge. */
  closed: boolean;
  /** Closed with a negative volume: every face faces in. */
  facingIn: boolean;
  volume: number;
  pieces: number;
  /** V − E + F, a vertex counted once on each piece it is on, and an edge where two solids touch once on each. */
  euler: number;
  samples: Record<string, Vec3[]>;
}

/**
 * Each mesh's check, kept for one step (`checkingOneStep`), by its geometry, its attributes' versions and its place:
 * strict reads the same objects before and after its undo, and the report again, and the check of a 90,000-triangle
 * object took half a second each time.
 */
let stepChecks: Map<THREE.BufferGeometry, { key: unknown[]; facts: MeshFacts }> | null = null;
let stepDepth = 0;
export async function checkingOneStep<T>(run: () => Promise<T>): Promise<T> {
  if (stepDepth++ === 0) stepChecks = new Map();
  try {
    return await run();
  } finally {
    if (--stepDepth === 0) stepChecks = null;
  }
}

function meshFacts(mesh: THREE.Mesh): MeshFacts {
  const g = mesh.geometry, pos = g.getAttribute("position"), normal = g.getAttribute("normal");
  // An interleaved attribute's changes count on its buffer.
  const version = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined) => (a && "isInterleavedBufferAttribute" in a ? a.data.version : a?.version);
  const key: unknown[] = [pos, version(pos), g.index, g.index?.version, normal, version(normal), ...mesh.matrixWorld.elements];
  const kept = stepChecks?.get(g);
  if (kept && kept.key.every((v, k) => v === key[k])) return kept.facts;
  const facts = checkMesh(mesh);
  stepChecks?.set(g, { key, facts });
  return facts;
}

/**
 * One pass over a mesh, in the world, on typed arrays: vertices welded by position, each edge counted by the direction
 * its faces run it, faces joined into pieces, and the signed volume. An edge two faces run the opposite ways is whole; one
 * face is a hole; two that run it the same way are faces wound against each other; two each way is two solids touching
 * along it (a Boolean's result where two parts meet at an edge: welding by position joins what the engine kept apart),
 * not a fault; any other count is non-manifold.
 */
function checkMesh(mesh: THREE.Mesh): MeshFacts {
  const { at, corners, triangles } = worldCorners(mesh);
  const n = at.length / 3;
  const samples: Record<string, Vec3[]> = { openEdges: [], nonManifoldEdges: [], flippedEdges: [], degenerate: [], sliversOnBends: [], insideOut: [] };
  const sample = (kind: string, x: number, y: number, z: number) => {
    const s = samples[kind]!;
    if (s.length < 6) s.push(mmv(fromWorld([x, y, z])));
  };

  // Welded by position (to 0.01 mm): a surface split for its normals or UVs counts as one. The rounded coordinates are
  // the keys of an open-addressed table, not strings.
  let size = 16;
  while (size < 2 * n) size <<= 1;
  const mask = size - 1;
  const slots = new Int32Array(size).fill(-1);
  const rounded = new Float64Array(3 * n);
  const firstOf = new Int32Array(n);
  const weld = new Int32Array(n);
  let welded = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.round(at[3 * i]! * 1e5), y = Math.round(at[3 * i + 1]! * 1e5), z = Math.round(at[3 * i + 2]! * 1e5);
    let h = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & mask;
    for (;;) {
      const w = slots[h]!;
      if (w === -1) {
        slots[h] = welded;
        rounded[3 * welded] = x;
        rounded[3 * welded + 1] = y;
        rounded[3 * welded + 2] = z;
        firstOf[welded] = i;
        weld[i] = welded++;
        break;
      }
      if (rounded[3 * w] === x && rounded[3 * w + 1] === y && rounded[3 * w + 2] === z) {
        weld[i] = w;
        break;
      }
      h = (h + 1) & mask;
    }
  }

  // Inside out: a triangle wound against its own normals (glTF's front is counter-clockwise). The views shade it by the
  // normals and draw it, so it passes for right; a path tracer sees its back and a single-sided material renders black
  // (a tree's bark: 93,048 of 93,110 triangles). The normals in the world, once a vertex.
  const normalAttr = mesh.geometry.getAttribute("normal");
  const mirrored = mesh.matrixWorld.determinant() < 0;
  let normals: Float64Array | null = null;
  if (normalAttr) {
    const m = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld).elements;
    normals = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      const x = normalAttr.getX(i), y = normalAttr.getY(i), z = normalAttr.getZ(i);
      const nx = m[0]! * x + m[3]! * y + m[6]! * z, ny = m[1]! * x + m[4]! * y + m[7]! * z, nz = m[2]! * x + m[5]! * y + m[8]! * z;
      const l = Math.hypot(nx, ny, nz) || 1;
      normals[3 * i] = nx / l;
      normals[3 * i + 1] = ny / l;
      normals[3 * i + 2] = nz / l;
    }
  }

  // Edges by their two welded vertices, in another open-addressed table: how many faces run it each way, and the
  // first two faces.
  let edgeSize = 16;
  while (edgeSize < 4 * triangles) edgeSize <<= 1;
  const edgeMask = edgeSize - 1;
  const lo = new Int32Array(edgeSize).fill(-1), hi = new Int32Array(edgeSize);
  const forward = new Uint16Array(edgeSize), backward = new Uint16Array(edgeSize);
  const face0 = new Int32Array(edgeSize), face1 = new Int32Array(edgeSize);
  const edge = (i: number, j: number, f: number): number => {
    const a = i < j ? i : j, b = i < j ? j : i;
    let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77)) & edgeMask;
    while (lo[h] !== -1 && (lo[h] !== a || hi[h] !== b)) h = (h + 1) & edgeMask;
    if (lo[h] === -1) {
      lo[h] = a;
      hi[h] = b;
      face0[h] = f;
      face1[h] = -1;
    } else if (face1[h] === -1) face1[h] = f;
    if (i < j) forward[h] = forward[h]! + 1;
    else backward[h] = backward[h]! + 1;
    return h;
  };

  const faceNormals = new Float32Array(3 * triangles);
  // The edge along a sliver's long side, by its slot; -1 for none.
  const sliverEdge = new Int32Array(triangles).fill(-1);
  const counted = new Uint8Array(triangles);
  let volume = 0, totalArea = 0, insideOut = 0, degenerate = 0, faces = 0;
  for (let f = 0; f < triangles; f++) {
    const ia = corners[3 * f]!, ib = corners[3 * f + 1]!, ic = corners[3 * f + 2]!;
    const ax = at[3 * ia]!, ay = at[3 * ia + 1]!, az = at[3 * ia + 2]!;
    const bx = at[3 * ib]!, by = at[3 * ib + 1]!, bz = at[3 * ib + 2]!;
    const cx = at[3 * ic]!, cy = at[3 * ic + 1]!, cz = at[3 * ic + 2]!;
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz), area = twice / 2;
    totalArea += area;
    if (normals && area >= 1e-12) {
      const sx = normals[3 * ia]! + normals[3 * ib]! + normals[3 * ic]!, sy = normals[3 * ia + 1]! + normals[3 * ib + 1]! + normals[3 * ic + 1]!, sz = normals[3 * ia + 2]! + normals[3 * ib + 2]! + normals[3 * ic + 2]!;
      if ((nx * sx + ny * sy + nz * sz < 0) !== mirrored) {
        insideOut++;
        sample("insideOut", ax, ay, az);
      }
    }
    if (area < 1e-12) {
      degenerate++;
      sample("degenerate", ax, ay, az);
      continue;
    }
    faceNormals[3 * f] = nx / twice;
    faceNormals[3 * f + 1] = ny / twice;
    faceNormals[3 * f + 2] = nz / twice;
    const va = weld[ia]!, vb = weld[ib]!, vc = weld[ic]!;
    if (va === vb || vb === vc || va === vc) continue;
    counted[f] = 1;
    faces++;
    const ab = edge(va, vb, f), bc = edge(vb, vc, f), ca = edge(vc, va, f);
    // A sliver: its height over its longest side under a fiftieth of that side (an angle under about 1°).
    const lab = Math.hypot(ux, uy, uz), lbc = Math.hypot(cx - bx, cy - by, cz - bz), lca = Math.hypot(vx, vy, vz);
    let longest = lab, slot = ab;
    if (lbc > longest) (longest = lbc), (slot = bc);
    if (lca > longest) (longest = lca), (slot = ca);
    if (twice / longest < longest / 50 && longest > 0.001) sliverEdge[f] = slot;
  }

  // Faces joined across whole edges (and across broken ones, which belong to one surface): not where two solids touch.
  const parent = new Int32Array(triangles);
  for (let f = 0; f < triangles; f++) parent[f] = f;
  const root = (f: number) => {
    while (parent[f] !== f) f = parent[f] = parent[parent[f]!]!;
    return f;
  };
  const middle = (h: number, kind: string) => {
    const a = 3 * firstOf[lo[h]!]!, b = 3 * firstOf[hi[h]!]!;
    sample(kind, (at[a]! + at[b]!) / 2, (at[a + 1]! + at[b + 1]!) / 2, (at[a + 2]! + at[b + 2]!) / 2);
  };
  let openEdges = 0, nonManifoldEdges = 0, flippedEdges = 0, touchingEdges = 0, edges = 0;
  for (let h = 0; h < edgeSize; h++) {
    if (lo[h] === -1) continue;
    const ways = forward[h]! + backward[h]!;
    edges += ways / 2;
    if (ways === 1) {
      openEdges++;
      middle(h, "openEdges");
      continue;
    }
    if (forward[h] === backward[h] && ways > 2) {
      touchingEdges++;
      continue;
    }
    if (forward[h] !== backward[h]) {
      if (ways === 2) (flippedEdges++, middle(h, "flippedEdges"));
      else (nonManifoldEdges++, middle(h, "nonManifoldEdges"));
    }
    const a = root(face0[h]!), b = root(face1[h]!);
    if (a !== b) parent[a] = b;
  }

  let slivers = 0, sliversOnBends = 0;
  const bend = Math.cos(THREE.MathUtils.degToRad(1));
  for (let f = 0; f < triangles; f++) {
    const h = sliverEdge[f]!;
    if (h < 0) continue;
    slivers++;
    const other = face0[h] === f ? face1[h]! : face0[h]!;
    if (other >= 0 && faceNormals[3 * f]! * faceNormals[3 * other]! + faceNormals[3 * f + 1]! * faceNormals[3 * other + 1]! + faceNormals[3 * f + 2]! * faceNormals[3 * other + 2]! < bend) {
      sliversOnBends++;
      middle(h, "sliversOnBends");
    }
  }

  // Pieces, and each vertex once on each piece it is on (two solids touching at a corner share it).
  let pieces = 0, vertices = 0;
  const pieceOf = new Int32Array(welded).fill(-1);
  const alsoOn = new Set<number>();
  for (let f = 0; f < triangles; f++) {
    if (!counted[f]) continue;
    const r = root(f);
    if (r === f) pieces++;
    for (let c = 0; c < 3; c++) {
      const v = weld[corners[3 * f + c]!]!;
      if (pieceOf[v] === -1) (pieceOf[v] = r, vertices++);
      else if (pieceOf[v] !== r && !alsoOn.has(v * triangles + r)) (alsoOn.add(v * triangles + r), vertices++);
    }
  }
  const closed = openEdges === 0 && nonManifoldEdges === 0 && flippedEdges === 0;
  volume = (mirrored ? -volume : volume) / 6;
  return {
    triangles,
    openEdges,
    nonManifoldEdges,
    flippedEdges,
    touchingEdges,
    degenerate,
    slivers,
    sliversOnBends,
    insideOut,
    closed,
    // Below a millionth of what its area could hold, a volume is a flat surface's rounding, not a direction.
    facingIn: closed && faces > 0 && volume < -1e-6 * totalArea ** 1.5,
    volume,
    pieces,
    euler: vertices - edges + faces,
    samples,
  };
}

/**
 * What is broken in an object's drawn surface: open edges, edges faces share unevenly (three, or two wound the same way),
 * empty triangles, triangles against their normals, a closed surface facing in throughout, and slivers on a bend. A sliver
 * on a flat face is how a fan fills a rounded cap and harmless; one whose long side runs along a bend (another face at an
 * angle across it) is what a Boolean leaves, and smooth shading streaks across it. With them, the object's pieces and
 * (closed) its genus, its handles or holes through it.
 */
function meshCheck(refs: string[]) {
  return refs.map((r) => {
    const counts = { triangles: 0, openEdges: 0, nonManifoldEdges: 0, flippedEdges: 0, touchingEdges: 0, degenerate: 0, slivers: 0, sliversOnBends: 0, insideOut: 0 };
    const samples: Record<string, Vec3[]> = {};
    const meshes = meshesOf(r);
    let closed = meshes.length > 0, volume = 0, pieces = 0, genus = 0, facingIn = 0;
    for (const mesh of meshes) {
      const m = meshFacts(mesh);
      for (const k of Object.keys(counts) as (keyof typeof counts)[]) counts[k] += m[k];
      for (const [k, v] of Object.entries(m.samples)) for (const p of v) if ((samples[k] ??= []).length < 6) samples[k]!.push(p);
      closed &&= m.closed;
      volume += m.volume;
      pieces += m.pieces;
      genus += (2 * m.pieces - m.euler) / 2;
      if (m.facingIn) facingIn += m.triangles;
    }
    const notes: string[] = [];
    if (facingIn) notes.push(`inside out throughout: closed with a negative volume (${+volume.toPrecision(4)}), so all ${facingIn} triangles face in and render black: flip its faces`);
    if (counts.touchingEdges) notes.push(`${counts.touchingEdges} ${counts.touchingEdges === 1 ? "edge" : "edges"} where two solids touch along an edge (two faces each way, as a Boolean leaves parts meeting there): not a fault`);
    const where = Object.fromEntries(Object.entries(samples).filter(([, v]) => v.length));
    return {
      node: nodeOf(r).name,
      ...counts,
      closed,
      ...(facingIn && { facingIn }),
      volume: +volume.toPrecision(6),
      pieces,
      ...(closed && { genus: genus + 0 }),
      ...(notes.length && { notes }),
      ...(Object.keys(where).length && { where }),
    };
  });
}

/** How far apart two boxes are (0 where they meet or overlap). */
function boxGap(a: THREE.Box3, b: THREE.Box3): number {
  let s = 0;
  for (const k of ["x", "y", "z"] as const) {
    const d = Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k]);
    s += d * d;
  }
  return Math.sqrt(s);
}

/** Within this share of the smaller one's size, two objects that don't touch almost do. */
const ALMOST = 0.02;
/** At most this many pairs measured a step, and for no more than this long: a large scene stays fast. */
const ALMOST_PAIRS = 16;
const ALMOST_MS = 300;

/**
 * Objects a step left almost touching something shown: for each it touched, the neighbours whose boxes come within 2%
 * of the smaller one's size, measured by `closestGap`; a gap above a hair (a ten-thousandth of that size) and under the
 * 2% is said, as a handle left floating off its mug is. Crossing or touching isn't.
 */
export function almostTouching(ids: readonly string[], limit = 12): { between: [string, string]; gap: number; at: [Vec3, Vec3]; note: string }[] {
  const started = performance.now();
  const shown = shownSurfaces();
  const boxes = new Map<string, THREE.Box3>();
  const boxOf = (id: string) => {
    let box = boxes.get(id);
    if (!box) {
      box = new THREE.Box3();
      // The geometry's own box turned into the world: a little larger than the surface, which only lets more through.
      for (const m of ownMeshes(id)) box.union(new THREE.Box3().setFromObject(m));
      boxes.set(id, box);
    }
    return box;
  };
  const sizeOf = (box: THREE.Box3) => Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
  const pairs: { a: string; b: string; gap: number; within: number }[] = [];
  const seen = new Set<string>();
  for (const a of ids.filter((id) => shown.includes(id)).slice(0, limit)) {
    const boxA = boxOf(a);
    if (boxA.isEmpty()) continue;
    for (const b of shown) {
      const pair = a < b ? `${a} ${b}` : `${b} ${a}`;
      if (b === a || seen.has(pair)) continue;
      const boxB = boxOf(b);
      if (boxB.isEmpty()) continue;
      const within = ALMOST * Math.min(sizeOf(boxA), sizeOf(boxB));
      const gap = boxGap(boxA, boxB);
      if (gap > within) continue;
      seen.add(pair);
      pairs.push({ a, b, gap, within });
    }
  }
  const units = unitsOf(model.doc);
  const out: ReturnType<typeof almostTouching> = [];
  for (const { a, b, within } of pairs.sort((p, q) => p.gap - q.gap).slice(0, ALMOST_PAIRS)) {
    if (performance.now() - started > ALMOST_MS) break;
    const gap = closestGap(a, b) as { distance: number; at?: [Vec3, Vec3] } | null;
    if (!gap?.at || gap.distance <= within / 200 || gap.distance >= within) continue;
    const names: [string, string] = [model.doc.nodes[a]!.name, model.doc.nodes[b]!.name];
    out.push({ between: names, gap: gap.distance, at: gap.at, note: `almost touch (gap ${gap.distance} ${units})` });
  }
  return out;
}

/**
 * What a modelling step left, for the objects it touched: each one's size (Max's axes, the scene's units), triangles, and whether
 * its surface is closed and manifold, with its problems only where it has some. Every writing tool's answer carries it,
 * so an agent checks a step without a `measure` or a `mesh_check` (2026-12-07). Objects
 * that draw nothing (lights, cameras, helpers) are left out; past `limit` objects, only how many.
 */
export function geometryReport(ids: readonly string[], limit = 12): { objects: unknown[]; more?: number } | null {
  const doc = model.doc;
  // Shown objects with a surface (a Boolean's hidden operand isn't one of the step's results).
  const shaped = ids.filter((id) => {
    const node = doc.nodes[id];
    const kind = node?.object ? doc.objects[node.object]?.base.kind : undefined;
    return !!node && isShown(doc, node) && !!kind && kind !== "light" && kind !== "camera" && kind !== "helper";
  });
  const drawn = shaped.filter((id) => ownMeshes(id).length);
  // One the step left drawing nothing (a DeleteMesh, a Boolean that took all of it) is said, not passed over.
  const empty = shaped.filter((id) => !drawn.includes(id) && !isShape(id)).map((id) => ({ node: doc.nodes[id]!.name, empty: true, ...withErrors(id) }));
  // One still drawing lines because a modifier that should have made its surface failed (a Loft refusing its shapes,
  // passed over by the engine): said with why, or the step would look as if nothing happened (a review, 2026-12-07).
  const failed = shaped.filter((id) => !drawn.includes(id) && isShape(id) && stackErrors(id).length).map((id) => ({ node: doc.nodes[id]!.name, lines: true, ...withErrors(id) }));
  if (!drawn.length && !empty.length && !failed.length) return null;
  // Past the limit, the ones with problems first: a fault on the thirteenth object was hidden behind "more" (inside-out
  // handle elbows found only by a later mesh_check).
  // Each object checked once, however many places read it (it was three times for each past the limit).
  const checks = new Map<string, ReturnType<typeof meshCheck>[number]>();
  const checkOf = (id: string) => checks.get(id) ?? checks.set(id, meshCheck([id])[0]!).get(id)!;
  const faulty = (id: string) => {
    const c = checkOf(id);
    return c.openEdges + c.nonManifoldEdges + c.flippedEdges + c.degenerate + c.insideOut + (c.facingIn ?? 0) + c.sliversOnBends > 0;
  };
  const listed = drawn.length > limit ? [...drawn.filter(faulty), ...drawn.filter((id) => !faulty(id))] : drawn;
  const objects = [...empty, ...failed, ...listed.slice(0, limit).map((id) => {
    const check = checkOf(id);
    const { size } = maxBox(boundsOf([id]));
    const problems = Object.fromEntries((["openEdges", "nonManifoldEdges", "flippedEdges", "degenerate", "insideOut", "facingIn", "sliversOnBends"] as const).filter((k) => (check[k] ?? 0) > 0).map((k) => [k, check[k]]));
    // Closed: no hole, no edge three faces share, no two faces wound against each other. Two solids touching along an
    // edge (two faces each way) are closed: a valid Boolean result, which welding by position used to read non-manifold.
    const closed = check.closed;
    // How much its problems matter, in a word (in testing, an agent couldn't tell harmless from not): `broken` for
    // holes, non-manifold edges or faces wound against their neighbours, `renders-black` for triangles inside out or a
    // closed surface facing in throughout (a path tracer shows their back), `cosmetic` for empty triangles and slivers on
    // bends (shading streaks at most).
    // A Plane is open by what it is: its open edges aren't a fault.
    const plane = (() => {
      const node = doc.nodes[id];
      const base = node?.object ? doc.objects[node.object]?.base : undefined;
      return base?.kind === "primitive" && base.type === "plane";
    })();
    const severity = check.nonManifoldEdges + check.flippedEdges > 0 || (!closed && !plane) ? "broken" : check.insideOut + (check.facingIn ?? 0) > 0 ? "renders-black" : check.degenerate + check.sliversOnBends > 0 ? "cosmetic" : undefined;
    // Pieces and genus only when they say something: one piece with no hole through it is what most objects are.
    const shape = check.pieces !== 1 || (check.genus ?? 0) !== 0 ? { pieces: check.pieces, ...(check.genus !== undefined && { genus: check.genus }) } : {};
    const stack = withErrors(id);
    // The check's notes (inside out throughout, solids touching along an edge) beside the stack's.
    const notes = [...(check.notes ?? []), ...(stack.notes ?? [])];
    // A volume only means something for a closed surface.
    return { node: check.node, size, triangles: check.triangles, closed, ...(closed && { volume: check.volume }), ...shape, ...(Object.keys(problems).length && { problems, severity }), ...(severity === "broken" && check.where ? { where: check.where } : {}), ...stack, ...(notes.length && { notes }) };
  })];
  return { objects, ...(drawn.length > limit && { more: drawn.length - limit }) };
}

/**
 * What the engine refused in a node's stack, each as "<modifier>: <why>" (it passes a failing modifier over), and in
 * its Boolean operands' own stacks, named by the operand ("operand X: boolean: why"): a cutter whose own cut was refused
 * handed the result a cutter without it, and nothing said so where the agent looked.
 */
function stackErrors(id: string, depth = 0): string[] {
  const object = model.doc.nodes[id]?.object;
  const record = object ? model.doc.objects[object] : undefined;
  const stack = object ? sceneView.stackOf(object) : null;
  if (!stack) return [];
  const out: string[] = [];
  for (let k = 0; k < stack.modifiers.length; k++) {
    const error = stack.error(k);
    // An operand named by its node's name, as the agent made it, not by its id.
    const named = (e: string) => e.replace(/operand "([^"]+)"/g, (all, ref: string) => (model.doc.nodes[ref] ? `operand "${model.doc.nodes[ref]!.name}"` : all));
    if (error) out.push(`${stack.modifiers[k]?.modifier.type ?? k}: ${named(error)}`);
  }
  if (depth < 4 && record)
    for (const m of record.modifiers) {
      const mod = model.doc.modifiers[m];
      if (mod?.type !== "boolean" || mod.enabled === false) continue;
      // A Boolean that failed names an operand that was inside out already: an operand's own Chamfer folding it gave
      // "came out no bigger", read as a shared plane.
      const failed = !!stack.error(record.modifiers.indexOf(m));
      for (const operand of (mod.params.operands as { id: string; enabled?: boolean }[] | undefined) ?? []) {
        if (operand.enabled === false || !model.doc.nodes[operand.id]) continue;
        const name = model.doc.nodes[operand.id]!.name;
        for (const e of stackErrors(operand.id, depth + 1)) out.push(`operand ${name}: ${e}`);
        if (!failed) continue;
        const folds = stackNotes(operand.id).filter((n) => /inside out/i.test(n));
        try {
          const check = meshCheck([operand.id])[0];
          const inverted = (check?.insideOut ?? 0) + (check?.facingIn ?? 0);
          if (folds.length || inverted) out.push(`operand ${name} is inside out${inverted ? ` (${inverted} triangles)` : ""}, which a Boolean can't read: fix it before the cut${folds.length ? `; ${folds.join("; ")}` : ""}`);
          else if (check?.triangles && !check.closed) out.push(`operand ${name} isn't closed (${check.openEdges} open, ${check.nonManifoldEdges} non-manifold, ${check.flippedEdges} wound against their neighbours), which a Boolean can't read`);
        } catch {
          // An operand that draws nothing here: its own errors above say why.
        }
      }
    }
  return out;
}
/**
 * What the engine notes about a modifier that worked (a Chamfer whose amount folds the surface, as Max's does), and each
 * Boolean operand it applied that did nothing useful, named by the operand ("boolean: operand X: the cut misses the part:
 * it removes nothing"): a cutter that missed left the part as it was, and the report read as a step that worked.
 */
function stackNotes(id: string): string[] {
  const object = model.doc.nodes[id]?.object;
  const stack = object ? sceneView.stackOf(object) : null;
  if (!stack) return [];
  const out: string[] = [];
  for (let k = 0; k < stack.modifiers.length; k++) {
    const type = stack.modifiers[k]?.modifier.type ?? k;
    // An operand's note stands beside another's failure: each operand is applied, or passed over, on its own.
    for (const n of sceneView.operandNotes(object!, k)) out.push(`${type}: operand ${model.doc.nodes[n.id]?.name ?? n.id}: ${n.note}`);
    if (stack.error(k)) continue;
    const note = stack.note(k);
    if (note) out.push(`${type}: ${note}`);
  }
  return out;
}
const withErrors = (id: string) => {
  const errors = stackErrors(id);
  const notes = stackNotes(id);
  return { ...(errors.length ? { errors } : {}), ...(notes.length ? { notes } : {}) };
};

/**
 * An object that draws lines, not a surface: a spline or shape until a modifier makes one, a graph drawing curves.
 * None isn't empty for it.
 */
function isShape(id: string): boolean {
  const node = model.doc.nodes[id];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  // A spline or shape by its stack's end, not its base: one a Loft or Extrude made a surface, then a Boolean emptied, is
  // empty (strict passed a Loft whose Boolean took all of it).
  if (object && (object.base.kind === "spline" || object.base.kind === "shape")) {
    const stack = sceneView.stackOf(object.id);
    return stack ? !!stack.shape() : true;
  }
  return sceneView.partsOf(id).some((p) => (p as THREE.Line).isLine && !!(p as THREE.Line).geometry?.getAttribute("position")?.count);
}

// ─── poly_select, poly_edit ──────────────────────────────────────────────────────────────────────────────────────

interface PolyAt {
  node: Id;
  object: Id;
  /** The Edit Poly modifier, or "base" for an Editable Poly. */
  modifier: string;
  mesh: PolyMesh;
  steps: PolyEditStep[];
  space: THREE.Matrix4;
}

/** The mesh an Edit Poly edits (its own result, as its levels pick on), or an Editable Poly's. */
function polyAt(ref: string, modifier?: string): PolyAt {
  const node = nodeOf(ref);
  const object = node.object ? model.doc.objects[node.object] : undefined;
  if (!object) throw new Error(`${ref} has no geometry.`);
  const space = sceneView.groupOf(node.id)?.children[0];
  if (!space) throw new Error(`${ref} isn't drawn.`);
  space.updateMatrixWorld(true);
  const mods = object.modifiers;
  const id = modifier ?? [...mods].reverse().find((m) => model.doc.modifiers[m]?.type === "editpoly") ?? (object.base.kind === "poly" ? "base" : undefined);
  if (!id) throw new Error(`${ref} has no Edit Poly and isn't an Editable Poly: add_modifier editpoly first.`);
  if (id === "base") {
    if (object.base.kind !== "poly") throw new Error(`${ref}'s base isn't an Editable Poly.`);
    return { node: node.id, object: object.id, modifier: "base", mesh: object.base.mesh, steps: [], space: space.matrixWorld.clone() };
  }
  const record = model.doc.modifiers[id];
  if (!record || record.type !== "editpoly") throw new Error(`${id} isn't an Edit Poly of ${ref}.`);
  const stack = sceneView.stackOf(object.id);
  if (!stack) throw new Error(`${ref}'s stack hasn't run.`);
  const bytes = stack.toBytes(mods.indexOf(id));
  const params = record.params as { ops?: PolyEditStep[] };
  return { node: node.id, object: object.id, modifier: id, mesh: { ...fromBytes(bytes), edges: polyEdges(bytes).flat() }, steps: params.ops ?? [], space: space.matrixWorld.clone() };
}

interface Where {
  ids?: number[];
  facing?: Vec3;
  within?: number;
  box?: { min: Vec3; max: Vec3 };
  material?: number;
  sharperThan?: number;
  open?: boolean;
  grow?: number;
  shrink?: number;
  loop?: boolean;
  ring?: boolean;
}

/** Parts at a level picked by where they are: in a box of the world, facing a way, of a material, by edge angle. */
function selectWhere(p: PolyAt, level: PolyLevel, where: Where, trace: string[] = []): Set<number> {
  const { mesh } = p;
  const t = topologyOf(mesh);
  const world = (i: number) => new THREE.Vector3(mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]).applyMatrix4(p.space);
  const polyNormal = (k: number) => {
    const poly = mesh.polygons[k]!;
    const n = new THREE.Vector3();
    // Newell's normal: right for any planar polygon, and a fair average for a bent one.
    for (let c = 0; c < poly.length; c++) {
      const a = world(poly[c]!), b = world(poly[(c + 1) % poly.length]!);
      n.x += (a.y - b.y) * (a.z + b.z);
      n.y += (a.z - b.z) * (a.x + b.x);
      n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
  };
  const box = where.box ? new THREE.Box3().setFromPoints([inScene(where.box.min), inScene(where.box.max)]).expandByScalar(1e-6) : null;
  const facing = where.facing ? inScene(where.facing).normalize() : null;
  const cosWithin = Math.cos(THREE.MathUtils.degToRad(where.within ?? 30));
  const all = [...allAt(mesh, t, level)];
  let picked = new Set<number>(where.ids ?? all);
  trace.push(`${picked.size} ${where.ids ? "listed" : "in all"}`);
  const keep = (test: (k: number) => boolean, label = "") => {
    picked = new Set([...picked].filter(test));
    trace.push(`${picked.size} ${label}`);
  };
  const partVertices = (k: number): number[] => (level === "vertex" ? [k] : level === "edge" || level === "border" ? t.edges[k]! : mesh.polygons[k]!);
  if (box) keep((k) => partVertices(k).every((i) => box.containsPoint(world(i))), "inside the box");
  if (level === "polygon" || level === "element") {
    if (facing) keep((k) => polyNormal(k).dot(facing) >= cosWithin, "facing that way");
    if (typeof where.material === "number") keep((k) => (mesh.materials?.[k] ?? 0) === where.material, "of that material");
  }
  if (level === "edge" || level === "border") {
    if (where.open) keep((k) => t.edgePolygons[k]!.length === 1, "open");
    if (typeof where.sharperThan === "number") {
      const limit = where.sharperThan;
      keep((k) => {
        const faces = t.edgePolygons[k]!;
        if (faces.length !== 2) return false;
        return THREE.MathUtils.radToDeg(polyNormal(faces[0]!).angleTo(polyNormal(faces[1]!))) > limit;
      }, "that sharp");
    }
    if (facing) keep((k) => t.edgePolygons[k]!.some((f) => polyNormal(f).dot(facing) >= cosWithin), "beside a polygon facing that way");
  }
  if (level === "vertex" && facing) keep((k) => t.vertexPolygons[k]!.some((f) => polyNormal(f).dot(facing) >= cosWithin), "on a polygon facing that way");
  if (level === "element") picked = convertSelection(mesh, t, "polygon", "element", picked);
  for (let n = 0; n < (where.grow ?? 0); n++) picked = grow(mesh, t, level, picked);
  for (let n = 0; n < (where.shrink ?? 0); n++) picked = shrink(mesh, t, level, picked);
  if (where.loop && (level === "edge" || level === "border")) picked = loop(mesh, t, picked);
  if (where.ring && (level === "edge" || level === "border")) picked = ring(mesh, t, picked);
  return picked;
}

/** A mesh's fingerprint: its counts and a sum over its points, so a change of shape or topology shows. */
function meshToken(mesh: PolyMesh): string {
  let h = 0;
  for (let i = 0; i < mesh.positions.length; i++) h = (h * 31 + Math.round(mesh.positions[i]! * 1e5)) | 0;
  for (const poly of mesh.polygons) for (const v of poly) h = (h * 17 + v) | 0;
  return `${mesh.positions.length / 3}v${mesh.polygons.length}p${(h >>> 0).toString(36)}`;
}

/** What a selection is: how many, which (up to 400), and where in the world. */
function describe(p: PolyAt, level: PolyLevel, picked: Set<number>) {
  const t = topologyOf(p.mesh);
  const box = new THREE.Box3();
  const verts = new Set<number>();
  for (const k of picked) for (const i of level === "vertex" ? [k] : level === "edge" || level === "border" ? t.edges[k]! : p.mesh.polygons[k]!) verts.add(i);
  for (const i of verts) box.expandByPoint(new THREE.Vector3(p.mesh.positions[3 * i], p.mesh.positions[3 * i + 1], p.mesh.positions[3 * i + 2]).applyMatrix4(p.space));
  const ids = [...picked].sort((a, b) => a - b);
  return {
    level,
    count: ids.length,
    ids: ids.slice(0, 400),
    ...(ids.length > 400 && { truncated: true }),
    ...(ids.length && { bounds: maxBox(box) }),
    mesh: { vertices: p.mesh.positions.length / 3, polygons: p.mesh.polygons.length, edges: t.edges.length, token: meshToken(p.mesh) },
  };
}

function polySelect(a: Record<string, unknown>) {
  const p = polyAt(String(a.node), typeof a.modifier === "string" ? a.modifier : undefined);
  const level = (a.level as PolyLevel) ?? "polygon";
  const picked = selectWhere(p, level, (a.where ?? {}) as Where);
  if (a.keep === true) {
    // Kept as the row's sub-object selection, left at its level, as picking in the panel does: the modifiers above
    // act on it (a Chamfer on these edges alone; in testing, 2026-12-07, no tool could set one).
    const kind = level === "vertex" ? "vertex" : level === "edge" || level === "border" ? "edge" : "polygon";
    const path = p.modifier === "base" ? `object:${p.object}/base/mesh/selection` : `modifier:${p.modifier}/params/selection`;
    const held = (p.modifier === "base" ? p.mesh.selection : (model.doc.modifiers[p.modifier]?.params.selection as SubObjectSelection | undefined)) ?? { level: null };
    model.transact("Select", () => model.set(path, { ...held, level, [kind]: [...picked] } as never));
  }
  return { node: a.node, modifier: p.modifier, ...(a.keep === true && { kept: true }), ...describe(p, level, picked) };
}

function polyEdit(a: Record<string, unknown>) {
  const p = polyAt(String(a.node), typeof a.modifier === "string" ? a.modifier : undefined);
  const level = (a.level as PolyLevel) ?? "polygon";
  const op = String(a.op ?? "");
  if (!op) throw new Error("Name the operation: op (inset, bevel, extrude, chamfer, connect, bridge, …).");
  const trace: string[] = [];
  // Indices name parts of the mesh as it was read: refused once it has changed (3dsmax-mcp's mesh_token).
  if (typeof a.expect === "string" && a.expect !== meshToken(p.mesh)) throw new Error("The mesh has changed since that token was read: its indices may name other parts now. Pick again with poly_select.");
  const picked = selectWhere(p, level, (a.where ?? {}) as Where, trace);
  if (!picked.size) throw new Error(`The selection is empty, nothing edited: ${trace.join(", then ")}.`);
  const step: PolyEditStep = { op, level, selection: [...picked], ...((a.settings ?? {}) as Record<string, unknown>) };
  const result = editPoly(toBytes(p.mesh), JSON.stringify(step));
  const mesh = fromBytes(result.mesh);
  model.transact(`Edit Poly: ${op}`, () => {
    if (p.modifier === "base") model.set(`object:${p.object}/base/mesh`, mesh);
    else model.set(`modifier:${p.modifier}/params/ops`, [...p.steps, step]);
  });
  return {
    node: a.node,
    modifier: p.modifier,
    op,
    picked: picked.size,
    ...(result.checked ? {} : { note: `${op} isn't checked against 3ds Max yet` }),
    result: { level: result.level, selection: result.selection.length, vertices: mesh.positions.length / 3, polygons: mesh.polygons.length },
  };
}

// ─── the tools ───────────────────────────────────────────────────────────────────────────────────────────────────

const WHERE_SCHEMA = {
  type: "object",
  description:
    "Which parts, every filter narrowing: ids; box {min, max} (world, Max's axes: every vertex of the part inside); facing [x, y, z] with within (degrees, 30) by the polygons' world normals; material (id); for edges open (on a border) and sharperThan (degrees between their two polygons); then grow / shrink (times), loop, ring.",
};

// ─── notes ───────────────────────────────────────────────────────────────────────────────────────────────────────
// What a person drew on the scene for the agent (lib/notes.ts): read in Max's axes and the scene's units, as everything
// else here; seen from where it was drawn; answered by marking it done with what was done.

const toMax = (p: Vec3) => mmv(fromWorld(p));
const fromMax = (p: unknown, what: string): Vec3 => {
  const v = vec(p);
  if (!v) throw new Error(`${what} is a point [x, y, z] in Max's axes.`);
  return toWorld(v) as Vec3;
};

/** A mark for an agent: its kind and object's name, its points now (Max's axes), and the object it was drawn on (it follows it). */
function markOut(id: Id): Record<string, unknown> | null {
  const m = markShape(id);
  if (!m) return null;
  const pts = m.points.map((p) => toMax(p.toArray() as Vec3));
  const on = m.on ? model.doc.nodes[m.on]?.name : undefined;
  const base = { kind: m.kind, mark: model.doc.nodes[id]?.name, ...(on && { on }) };
  switch (m.kind) {
    case "pin":
      return { ...base, at: pts[0], ...(m.text && { text: m.text }) };
    case "arrow":
      return { ...base, from: pts[0], to: pts.at(-1), ...(pts.length > 2 && { points: pts }) };
    case "measure":
      return { ...base, from: pts[0], to: pts.at(-1), mm: Math.round(lengthMm(m.points) * 10) / 10 };
    case "region": {
      // What it holds: the objects mostly inside the rectangle's box, given a depth of half its size each way off its plane.
      // Off its plane only: the rectangle's corners moved each way along its normal by a quarter of its size.
      const flat = new THREE.Box3().setFromPoints(m.points);
      const depth = flat.getSize(new THREE.Vector3()).length() * 0.25;
      const n = new THREE.Vector3().crossVectors(m.points[1]!.clone().sub(m.points[0]!), m.points[2]!.clone().sub(m.points[0]!)).normalize();
      const box = new THREE.Box3().setFromPoints(m.points.flatMap((p) => [p.clone().addScaledVector(n, depth), p.clone().addScaledVector(n, -depth)]));
      return { ...base, points: pts, inside: nodesInside(box.min.toArray() as Vec3, box.max.toArray() as Vec3) };
    }
    default:
      return { ...base, points: pts, ...(m.closed && { closed: true }) };
  }
}

/**
 * What "everything in here" names: the objects shown whose own surfaces are mostly inside the region (half their box
 * or more), not a floor or a room it merely touches, nor a parent for its children's sake.
 */
function nodesInside(min: Vec3, max: Vec3): string[] {
  const region = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
  const names: string[] = [];
  const volume = (b: THREE.Box3) => {
    const s = b.getSize(new THREE.Vector3());
    // A flat part counts by its area: a sliver of depth would make any overlap look whole.
    const e = Math.max(s.x, s.y, s.z) * 1e-3;
    return Math.max(s.x, e) * Math.max(s.y, e) * Math.max(s.z, e);
  };
  for (const n of Object.values(model.doc.nodes)) {
    if (sceneView.iconOf(n.id) || !isShown(model.doc, n)) continue;
    const box = new THREE.Box3();
    for (const part of sceneView.partsOf(n.id)) if ((part as THREE.Mesh).isMesh && visibleUp(part)) box.union(new THREE.Box3().setFromObject(part));
    if (box.isEmpty() || !box.intersectsBox(region)) continue;
    if (volume(box.clone().intersect(region)) >= 0.5 * volume(box)) names.push(n.name);
  }
  return names.length > 40 ? [...names.slice(0, 40), `and ${names.length - 40} more`] : names;
}

function markIn(raw: unknown, k: number): MarkInput {
  const m = (raw ?? {}) as Record<string, unknown>;
  const what = `Mark ${k + 1}`;
  const v = (p: unknown, name: string) => new THREE.Vector3(...fromMax(p, `${what}'s ${name}`));
  const pts = (list: unknown) => {
    if (!Array.isArray(list) || list.length < 2) throw new Error(`${what}'s points are a list of two or more [x, y, z].`);
    return list.map((p, i) => v(p, `point ${i + 1}`));
  };
  switch (m.kind) {
    case "pin":
    case "label":
      return { kind: "pin", points: [v(m.at, "at")], ...(typeof m.text === "string" && m.text.trim() && { text: m.text }) };
    case "stroke":
    case "line":
    case "spline":
      return { kind: m.kind === "stroke" ? "stroke" : "line", points: pts(m.points), ...(m.closed === true && { closed: true }) };
    case "arrow":
    case "measure":
      return { kind: m.kind, points: m.points ? pts(m.points) : [v(m.from, "from"), v(m.to, "to")] };
    case "region": {
      if (m.points) return { kind: "region", points: pts(m.points), closed: true };
      // A box given as min and max: the rectangle through its middle, across its two largest sides.
      const [a, b] = [v(m.min, "min"), v(m.max, "max")];
      const box = new THREE.Box3().setFromPoints([a, b]);
      const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      const thin = size.x <= size.y && size.x <= size.z ? "x" : size.y <= size.z ? "y" : "z";
      const [u, w] = (["x", "y", "z"] as const).filter((axis) => axis !== thin);
      const corner = (su: number, sw: number) => c.clone().setComponent("xyz".indexOf(u!), su < 0 ? box.min[u!] : box.max[u!]).setComponent("xyz".indexOf(w!), sw < 0 ? box.min[w!] : box.max[w!]);
      return { kind: "region", points: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], closed: true };
    }
    default:
      throw new Error(`${what}: kind is one of pin, stroke, line, arrow, measure, region.`);
  }
}

function noteOut(n: NoteRecord, index: number) {
  return {
    id: n.id,
    number: index + 1,
    name: n.name,
    ...(n.description && { description: n.description }),
    state: n.state,
    author: n.author,
    created: n.created,
    ...(n.done && { done: n.done }),
    ...(n.camera && { drawnFrom: n.camera.ortho ? { orthographic: true, looking: mmv(fromWorld(new THREE.Vector3(...n.camera.target).sub(new THREE.Vector3(...n.camera.position)).normalize().toArray() as Vec3)), at: toMax(n.camera.target), height: mm(n.camera.height ?? 0) } : { eye: toMax(n.camera.position), target: toMax(n.camera.target) } }),
    marks: marksOf(n.id).map(markOut).filter(Boolean),
  };
}

function notesTool(a: Record<string, unknown>) {
  const which = a.state === "done" || a.state === "all" ? a.state : "open";
  const all = notesList();
  const notes = all.map((n, i) => ({ n, i })).filter(({ n }) => which === "all" || n.state === which).map(({ n, i }) => noteOut(n, i));
  return {
    units: unitsOf(model.doc),
    axes: "Max (Z up)",
    notes,
    ...(which !== "all" && all.length !== notes.length && { others: `${all.length - notes.length} ${which === "open" ? "done" : "open"} not listed (state: "all")` }),
    ...(!notes.length && { note: which === "open" ? "No open notes." : "None." }),
  };
}

async function noteLook(a: Record<string, unknown>) {
  const note = noteOf(String(a.id ?? ""));
  if (!note) throw new Error(`No note ${String(a.id)}: \`notes\` lists them.`);
  const index = notesList().findIndex((n) => n.id === note.id);
  const size = typeof a.size === "number" ? a.size : 900;
  const cam = note.camera;
  const view = cam?.view as { aspect?: number } | undefined;
  const aspect = view?.aspect && view.aspect > 0.2 ? view.aspect : 4 / 3;
  // Its turn as drawn (a view from straight above has no other up).
  const up = cam?.up ? mmv(fromWorld(cam.up)) : undefined;
  // The views' field of view is horizontal; look's is vertical.
  const vfov = (2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(cam?.fov ?? 45) / 2) / aspect) * 180) / Math.PI;
  const points = marksOf(note.id).flatMap((m) => markShape(m)?.points ?? []);
  const fromDrawn = !!cam && a.fit !== true;
  const direction = cam ? new THREE.Vector3(...cam.position).sub(new THREE.Vector3(...cam.target)).normalize() : inScene([0, -1, 0.35]).normalize();
  const reach = viewports.value?.activeView.bounds.radius ?? 100;
  let args: Record<string, unknown>;
  if (fromDrawn && cam.ortho) {
    // An orthographic view keeps only a direction and how much it showed: the eye set back along it, outside the scene.
    const target = new THREE.Vector3(...cam.target);
    const eye = target.clone().addScaledVector(direction, Math.min(900, Math.max((cam.height ?? reach) * 3, reach * 2.2)));
    args = { eye: inMax(eye), target: inMax(target), ortho: true, height: cam.height ?? reach };
  } else if (fromDrawn) args = { eye: inMax(new THREE.Vector3(...cam.position)), target: inMax(new THREE.Vector3(...cam.target)), fov: vfov };
  else {
    if (!points.length) throw new Error("The note has no marks to frame and no view it was drawn from.");
    const sphere = new THREE.Sphere().setFromPoints(points);
    sphere.radius = Math.max(sphere.radius, 0.02 / metresPerUnit(model.doc));
    // From the direction it was drawn from, else the front; close enough that its marks fill most of the frame.
    const eye = sphere.center.clone().addScaledVector(direction, cam?.ortho ? Math.min(900, reach * 2.2) : (sphere.radius * 1.4) / Math.sin(THREE.MathUtils.degToRad(Math.min(vfov, 60)) / 2));
    args = { eye: inMax(eye), target: inMax(sphere.center), ...(cam?.ortho ? { ortho: true, height: sphere.radius * 2.8 } : { fov: vfov }) };
  }
  const out = (await look({ ...args, ...(up && { up }), aspect, size, notes: [note.id] })) as { content: Content[] };
  out.content.unshift({ type: "text", text: JSON.stringify({ note: noteOut(note, index), seen: fromDrawn ? `from where it was drawn${cam.ortho ? " (an orthographic view)" : ""}` : "framed on its marks" }) });
  return out;
}

function addNoteTool(a: Record<string, unknown>) {
  if (typeof a.name !== "string" || !a.name.trim()) throw new Error("A note needs a name: what it is about, short.");
  const marks = Array.isArray(a.marks) ? a.marks.map(markIn) : [];
  // The person's open note stays open, and the agent's is framed on its marks (not the view the person has now).
  const id = addNote({ name: a.name, ...(typeof a.description === "string" && { description: a.description }), author: "agent", marks }, { select: false, view: false });
  return { id, number: notesList().findIndex((n) => n.id === id) + 1 };
}

function noteDoneTool(a: Record<string, unknown>) {
  const note = noteOf(String(a.id ?? ""));
  if (!note) throw new Error(`No note ${String(a.id)}: \`notes\` lists them.`);
  const state = a.state === "open" ? "open" : "done";
  if (state === "done" && (typeof a.what !== "string" || !a.what.trim())) throw new Error("Say what was done (`what`): the person reads it beside the note.");
  setNoteState(note.id, state, "agent", typeof a.what === "string" ? a.what : undefined);
  return { id: note.id, name: note.name, state };
}

export function agentTools(): AgentTool[] {
  const wrap = (fn: (a: Record<string, unknown>) => unknown) => async (args: Record<string, unknown>) => {
    try {
      const out = await fn(args ?? {});
      return out && typeof out === "object" && Array.isArray((out as { content?: unknown }).content) ? (out as { content: Content[] }) : text(out);
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
    }
  };
  return [
    {
      name: "notes",
      description:
        "The notes the person drew on the scene for you: each a name, maybe a description, and marks that together show what they mean (Max's axes, the scene's units). Each mark is an object on the Notes layer (`mark`: its name; `on`: the object it was drawn on, which it follows): pin (a point, `text` when it says something), stroke (a freehand line), line (a line through points, maybe closed), arrow (from → to: move this there, this way), measure (a length, with `mm`), region (a rectangle: `inside` names the objects it holds). Open notes by default (`state`: done or all). Work on what a note asks, see it with `note`, and when it's addressed mark it with `note_done` and what you did. Read-only.",
      inputSchema: { type: "object", properties: { state: { type: "string", enum: ["open", "done", "all"] } } },
      readOnly: true,
      execute: wrap(notesTool),
    },
    {
      name: "note",
      description:
        "One note as the person saw it: an image from the view it was drawn from with its marks over the scene (`fit: true` frames its marks instead), and the note itself. Use it before changing what a note is about, and again after, to check.",
      inputSchema: { type: "object", properties: { id: { type: "string" }, fit: { type: "boolean" }, size: { type: "number" } }, required: ["id"] },
      readOnly: true,
      execute: wrap(noteLook),
    },
    {
      name: "add_note",
      description:
        "Adds a note of your own (shown as the agent's): a name, a description, and marks as `notes` gives them (Max's axes, the scene's units: pin { at, text? }, stroke or line { points, closed? }, arrow or measure { from, to }, region { points } or { min, max }). For pointing the person at something: a question, a choice to make, what you couldn't do.",
      inputSchema: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, marks: { type: "array", items: { type: "object" } } }, required: ["name"] },
      readOnly: false,
      execute: wrap(addNoteTool),
    },
    {
      name: "note_done",
      description: "Marks a note done, with what you did (`what`, one or two sentences the person reads beside the note); `state: open` opens it again. The note is kept.",
      inputSchema: { type: "object", properties: { id: { type: "string" }, what: { type: "string" }, state: { type: "string", enum: ["done", "open"] } }, required: ["id"] },
      readOnly: false,
      execute: wrap(noteDoneTool),
    },
    {
      name: "open_host_asset",
      description:
        "Opens a host app's scene file (File > Set Pieces and Assets > Open) in place of the open scene, which isn't kept: save_scene_file first when it may matter. `host` as hosts.local.json names it (\"my-game\"), `file` under its assets folder (\"rock-01/v1.scene.json\"). Without `file`, lists the host's asset files. A scripted asset (`crate/v5.script.ts`, docs/scripting.md \"Scenes from scripts\") runs on `values` (each held in the range the script exports) and shows the scene it makes; call again with other values to run it again (the views stay). It answers with the values it ran and how each ranges.",
      inputSchema: { type: "object", properties: { host: { type: "string" }, file: { type: "string" }, values: { type: "object", description: "A scripted asset's values, by name: { variant: 3, fill: 60 }." } }, required: ["host"] },
      readOnly: false,
      execute: wrap(async (a) => {
        const assets = await import("./assets.ts");
        if (typeof a.file !== "string") return { host: a.host, files: await assets.listAssets(String(a.host)) };
        if (a.file.endsWith(".script.ts")) {
          const values = Object.fromEntries(Object.entries((a.values ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "number")) as Record<string, number>;
          const open = assets.openScript.value;
          // The open script's other values kept: a call with one value changes that one.
          const kept = open && open.host === a.host && open.file === a.file ? { ...open.values, ...values } : values;
          await assets.openScriptFile(String(a.host), a.file, kept);
          const ran = assets.openScript.value;
          return { opened: a.file, host: a.host, values: ran?.values, ranges: ran?.ranges };
        }
        await assets.openAssetFile(String(a.host), a.file);
        return { opened: a.file, host: a.host };
      }),
    },
    {
      name: "save_host_asset",
      description:
        "Saves the scene into a host app's assets folder as a scene document the app cooks with @3js-studio/cook: with `file`, as that file (refused if it exists, unless `replace`), then open; without, back into the asset that is open (Save), or as its next version with `newVersion` (\"rock-01/v2.scene.json\"). A camera background's image is best named as a path under the host's folder, which the app reads too; an image kept in the studio (an asset key) isn't in the file.",
      inputSchema: { type: "object", properties: { host: { type: "string" }, file: { type: "string" }, replace: { type: "boolean" }, newVersion: { type: "boolean" } } },
      readOnly: false,
      execute: wrap(async (a) => {
        const assets = await import("./assets.ts");
        if (typeof a.file === "string") {
          if (typeof a.host !== "string") throw new Error("Name the host with the file.");
          return { said: await assets.saveAssetAs(a.host, a.file, a.replace === true) };
        }
        return { said: a.newVersion === true ? await assets.saveAssetAsNewVersion() : await assets.saveAsset() };
      }),
    },
    {
      name: "look",
      description:
        "The agent's own view, drawn off screen (the user's views are untouched; works with the tab in the background). Its caption's `image` says what it holds (meanLight 0 to 1, the share blownOut, black, and drawn: more than the background), with a `warning` when it shows nothing to judge (only background, nearly all black, mostly blown out). Camera: none given (or `fit: []`) frames everything shown; `camera` (a side: front, back, left, right, top or bottom, orthographic and fitted to what is shown; perspective, the user's view; or a camera's name), or `fit` (objects framed from the direction `from`, default [0,-1,0] = the front, `margin` 0.05), or `eye` and `target`; `ortho` for an orthographic one, `fov` (30, vertical), `up`; a camera from match_camera is passed as its `look`. `shading`: shaded (as the views), clay (grey matcap: form alone), clay+wire, wire, normals, mask (white on black), parts (each object flat and unlit in its wire colour, on black: set the wire colours to a parts map's and compare with `reference` blend or difference), depth (grey by distance along the view over what is shown, near white, far black, as a depth map). `only`: objects to show alone. `size` (longest side, 900), `aspect`. `reference`: { image (an asset key from load_image, a URL or a data: URL), crop [x, y, w, h] in its pixels, mode: edges (default; its outlines magenta, the model's cyan, white where they agree) | blend (with opacity) | difference | side }: the frame takes the crop's aspect, so with ortho and `fit` on the outermost objects and margin 0, crop the reference to the same outline and the two line up. `marks`: [{ at: [x, y, z], label }] drawn as dots. Returns the image and a caption with the view's token for view_point and, ortho, pixels per mm.",
      inputSchema: {
        type: "object",
        properties: {
          camera: { type: "string" },
          look: { type: "object", description: "A camera from match_camera, passed as it came: eye, target, up, fov, aspect." },
          fit: { type: "array", items: { type: "string" } },
          from: { type: "array", items: { type: "number" } },
          margin: { type: "number" },
          eye: { type: "array", items: { type: "number" } },
          target: { type: "array", items: { type: "number" } },
          up: { type: "array", items: { type: "number" } },
          ortho: { type: "boolean" },
          fov: { type: "number" },
          height: { type: "number", description: "An ortho view's height in the scene's units, with eye and target." },
          shading: { type: "string", enum: ["shaded", "clay", "clay+wire", "wire", "normals", "mask"] },
          only: { type: "array", items: { type: "string" } },
          size: { type: "number" },
          aspect: { type: "number" },
          background: { type: "string" },
          bake: { type: "string", enum: ["baked", "bakedLight", "occlusion", "complete"], description: "What was baked, as a view's shading menu shows it: baked (colour times lightmap, unlit), bakedLight (the lightmap alone), occlusion, complete. Objects without that bake draw as usual." },
          lighting: { type: "string", enum: ["scene", "studio"], description: "studio: a neutral room, a soft key and a pale floor instead of the scene's own lights and sky, to compare with a product photo." },
          reference: { type: "object" },
          marks: { type: "array", items: { type: "object" } },
          labels: { type: "object", description: "{ node, level: vertex | edge | polygon, modifier?, ids?, max? }: an Edit Poly's parts numbered on the image, those facing the camera." },
          notes: { type: ["boolean", "array"], items: { type: "string" }, description: "true: the scene's notes drawn over the image (all but those hidden, whether or not the views show notes now); or a list of note ids, those alone." },
        },
      },
      readOnly: true,
      execute: wrap(look),
    },
    {
      name: "match_camera",
      description:
        "Camera Match, as 3ds Max's: the camera a photo was taken with, solved from points you know in both: `points` [{ pixel: [x, y] from the photo's top-left, at: [x, y, z] where that is in the scene (Max's axes; a corner of the model you built, a point you measured) }], four at least, six or more spread in depth (not all on one plane) for a sure answer; `size` [width, height] of the photo in pixels, or `image` (an asset key or a data: URL) to read it from. Returns the camera as look takes it (`look`: eye, target, up, fov, aspect: pass them to look, with the photo as its `reference` to lay one over the other), how far each point lands from its pixel and their rms (a few pixels: a good match; tens: a wrong pair, or the model's proportions off, which is worth knowing), and a `view` token for view_point. Match once per photo, early: a model built against a matched camera gets its proportions right the first time.",
      inputSchema: {
        type: "object",
        properties: {
          points: { type: "array", items: { type: "object", properties: { pixel: { type: "array", items: { type: "number" } }, at: { type: "array", items: { type: "number" } } }, required: ["pixel", "at"] } },
          size: { type: "array", items: { type: "number" } },
          image: { type: "string" },
        },
        required: ["points"],
      },
      readOnly: true,
      execute: wrap(cameraMatchTool),
    },
    {
      name: "view_point",
      description:
        "Between a look's pixels and the scene, by the look's token (`view`): `project` world points (Max's axes) to pixels, with whether each is in front of the camera (not whether it is hidden); `pick` pixels [x, y] to the surface there: its object, point, normal and distance.",
      inputSchema: { type: "object", properties: { view: { type: "string" }, project: { type: "array", items: { type: "array", items: { type: "number" } } }, pick: { type: "array", items: { type: "array", items: { type: "number" } } } }, required: ["view"] },
      readOnly: true,
      execute: wrap(viewPoint),
    },
    {
      name: "place",
      description:
        "Moves an object by its drawn box against another object or a coordinate, instead of computing positions (Max's axes, Z up, the scene's units; one undo step). `on`: rest it on top of another (its bottom on the other's top; `centered` also centres it over it; `gap` leaves a space). `align`: rules { axis: x | y | z, edge: min | center | max (default center), to: another object and its toEdge (default the same edge), or value: a coordinate, gap? }, e.g. flush with a wall's left side: { axis: x, edge: min, to: Wall, toEdge: min }; beside it: { axis: x, edge: min, to: Wall, toEdge: max, gap: 0.05 }. Answers how far it moved; the distance between two objects is `measure`'s `gap`.",
      inputSchema: {
        type: "object",
        properties: {
          node: { type: "string" },
          on: { type: "string" },
          centered: { type: "boolean" },
          gap: { type: "number" },
          align: { type: "array", items: { type: "object", properties: { axis: { type: "string", enum: ["x", "y", "z"] }, edge: { type: "string", enum: ["min", "center", "max"] }, to: { type: "string" }, toEdge: { type: "string", enum: ["min", "center", "max"] }, value: { type: "number" }, gap: { type: "number" } }, required: ["axis"] } },
        },
        required: ["node"],
      },
      readOnly: false,
      execute: wrap(place),
    },
    {
      name: "measure",
      description:
        "Sizes to four decimals, Max's axes (Z up), in the scene's units (its answer says which): each object's drawn box (`nodes`; none named: everything shown) (min, max, size, centre), triangles and volume (signed: negative where the surface faces in; meaningful when closed); `section` { axis: x | y | z, at, nodes? }: where that plane cuts the objects, as outlines in the plane's other two axes (a profile to compare with a drawing); `gap` [a, b]: the closest the two objects' surfaces come and where (0: touching or crossing).",
      inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" } }, section: { type: "object" }, gap: { type: "array", items: { type: "string" } } } },
      readOnly: true,
      execute: wrap(measure),
    },
    {
      name: "mesh_check",
      description:
        "What is broken in objects' drawn surfaces, after their stacks: open edges (holes, where a closed part should have none), edges three or more faces share unevenly (`nonManifoldEdges`), edges whose two faces are wound the same way (`flippedEdges`: a face wound against its neighbours), empty triangles, triangles wound inside out against their own normals (they look right in the views and render black in a path tracer when single-sided), a closed surface facing in throughout (`facingIn`, its volume negative, said in `notes`), and slivers (counted; those whose long side runs along a bend, as a Boolean leaves them, listed), each with up to six places in the world (Max's axes). Also `closed`, the signed `volume`, `pieces` (parts joined by no edge) and, closed, `genus` (holes through it: a mug 1, a box 0). An edge two solids touch along (two faces each way, as a Boolean leaves parts meeting at an edge) is counted in `touchingEdges` and noted, not a fault.",
      inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" }, description: "The objects to check; none: everything shown." } } },
      readOnly: true,
      execute: wrap((a) => meshCheck(Array.isArray(a.nodes) && a.nodes.length ? (a.nodes as string[]) : shownSurfaces())),
    },
    {
      name: "poly_select",
      description:
        "Which parts of an Edit Poly's mesh (its own result, as its levels pick on; `modifier` its id, else the top Edit Poly, else an Editable Poly's own) a `where` picks at a `level` (vertex, edge, border, polygon, element): their count, ids (up to 400) and box. Nothing changes, unless `keep`: try a `where` here before poly_edit. With `keep: true` the parts become that row's sub-object selection, left at the level, as picking them in the panel does, and the modifiers above act on them alone (a Chamfer on these edges, a Bend on these polygons): add an Edit Poly, keep a selection on it, then add the modifier above.",
      inputSchema: { type: "object", properties: { node: { type: "string" }, modifier: { type: "string" }, level: { type: "string", enum: ["vertex", "edge", "border", "polygon", "element"] }, where: WHERE_SCHEMA, keep: { type: "boolean" } }, required: ["node", "level"] },
      readOnly: false,
      execute: wrap(polySelect),
    },
    {
      name: "poly_edit",
      description:
        "Runs one Edit Poly operation on the parts a `where` picks (as poly_select), recorded as a step of the Edit Poly (or into an Editable Poly's mesh), one undo step. `op` and `settings` as the engine takes them: inset { type: group | polygon, amount }, bevel { type, height, outline }, extrude { type, height } (edges, vertices { height, width }), outline { amount }, chamfer (edges) { type: standard | quad, amount }, connect (edges) { segments, pinch, slide }, bridge { segments }, cap (border), delete, remove, weld { threshold }, meshSmooth, tessellate, makePlanar { axis }, slice { plane: { point, normal } }, hinge, setMaterial { id }, autoSmooth { threshold }. Returns what it picked and the mesh after. `expect`: the mesh token poly_select gave, so a pick by ids is refused once the mesh has changed.",
      inputSchema: { type: "object", properties: { node: { type: "string" }, modifier: { type: "string" }, level: { type: "string" }, where: WHERE_SCHEMA, op: { type: "string" }, settings: { type: "object" }, expect: { type: "string" } }, required: ["node", "level", "op"] },
      readOnly: false,
      execute: wrap(polyEdit),
    },
  ];
}
