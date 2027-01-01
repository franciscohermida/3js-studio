// IK handles from the studio's side (scene's handles.ts says what one does): pulled by the gizmo and by typed values, made
// from the right click, and marked in the views, where they are pressed. A handle is an object like any other to the rest of
// the studio; what is particular to it is here.
import { type Axes, axisToWorld, handleChain, handleParts, handleSays, ikPlace, type Id, inputOf, INSIDE, interfaceOf, isInput, isPickable, metresPerUnit, type NodeHandle, newHandle, ownAxis, placedIn, underRay, type Pulling, pullingOf, pullTo, type SceneDocument, subtree, type Vec3 } from "@3js-studio/scene";
import { drawnFromParts } from "@3js-studio/cook";
import { LAYER, type View } from "@3js-studio/viewport";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { computed, ref, watch } from "vue";

import { placedScenes, placedVersion } from "./generatorTypes.ts";
import { drawnUnder, exposedIn, insideHidden, insideOf, insideWorld, isInside, opened, sayInside } from "./inside.ts";
import { autoKey } from "./animation.ts";
import { isolated } from "./organise.ts";
import { actions, docVersion, isolation, model, sceneView, selected, selection, setTool, showHelpers, tool, viewports, world } from "./studio.ts";

/** A node, or an exposed object, with the scene it is in. */
function standing(id: string): { doc: SceneDocument; node: SceneDocument["nodes"][string] } | null {
  if (isInside(id)) return insideOf(id);
  const node = model.doc.nodes[id];
  return node ? { doc: model.doc, node } : null;
}
export const handleSet = (id: string | undefined): NodeHandle | undefined => (id ? standing(id)?.node.handle : undefined);

// ── Pulled ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The most a part turns in a drag, in degrees a second: where the nearest pose is suddenly another, the arm swings to it. By the clock, so a scene slow to draw doesn't leave it behind. */
const FASTEST = 720;
/** The least and the most time one step of a drag counts for, in seconds. */
const [SHORTEST, LONGEST] = [1 / 60, 0.1];

/** A handle held, from where it stands now: brought to places in the world, or turned as they are. */
export interface Hold {
  /** Turns the joints, in the edit under way. False while it is still on its way there, which `last` doesn't wait for. `seconds`: since the step before. `once`: a place given by itself, for which another way of bending will do. `ray`: the pointer's, where it is dragged freely: what only slides keeps under it. */
  to(world: THREE.Matrix4, how: { turn: boolean; last: boolean; once?: boolean; seconds?: number; ray?: THREE.Ray | null }): boolean;
}
/** What stops the handle being dragged short of the pointer; empty where nothing does. */
export const pullSays = ref("");
function shortOf({ scene, chain }: Pulling, atLimit: readonly string[]): string {
  const names = atLimit.map((key) => {
    const set = chain.sets[key]!;
    return isInput(set) ? (inputOf(interfaceOf(scene), set.input)?.label ?? set.input) : (scene.nodes[set.node]?.name ?? set.node);
  });
  return `As far as it goes${names.length ? `: at a limit, ${names.join(", ")}` : ""}.`;
}
/** Holds a handle by what stands where it does; null for what is none, or one nothing carries: that moves as any object. */
export function holdHandle(id: string, object: THREE.Object3D): Hold | null {
  if (!handleSet(id)) return null;
  const first = pullingOf(model.doc, placedScenes.docOf, id);
  if (!first) return null;
  const { pose: rest } = first.chain;
  const kept = ikPlace(first.chain, rest).axes;
  // From the world to its parent's space as the drag began, in its own scene's unit.
  const under = object.parent ? object.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
  const unit = metresPerUnit(model.doc) / metresPerUnit(first.scene);
  const [position, rotation, scale] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  let after = rest;
  return {
    to(world, { turn, last, once, seconds = 0, ray }) {
      const now = pullingOf(model.doc, placedScenes.docOf, id, after);
      if (!now) return true;
      under.clone().multiply(world).decompose(position, rotation, scale);
      const there = ikPlace(first.chain, rest, { position: position.multiplyScalar(unit).toArray() as Vec3, rotation: rotation.toArray() });
      // The ray's two points, as the handle's own place is read.
      const seen = (p: THREE.Vector3) => ikPlace(first.chain, rest, { position: p.applyMatrix4(under).multiplyScalar(unit).toArray() as Vec3, rotation: rotation.toArray() }).at;
      const [from, past] = !turn && ray ? [seen(ray.origin.clone()), seen(ray.at(1, new THREE.Vector3()))] : [];
      const along = from && underRay(now.chain, now.chain.pose, { origin: from, direction: past!.map((v, k) => v - from[k]!) as Vec3 });
      const ask: { at?: Vec3; axes?: Axes } = turn ? { axes: there.axes } : { at: along ?? there.at };
      const out = pullTo(now.chain, ask, { rest, kept, ...(last ? { search: once } : { most: FASTEST * Math.min(LONGEST, Math.max(SHORTEST, seconds)) }) });
      pullSays.value = !turn && !out.reached ? shortOf(now, out.atLimit) : "";
      if (last && autoKey.value && isInside(id)) pullSays.value = "Moved with no keys: Auto Key has none for what is inside a placed scene. Animate it in its own scene.";
      after = out.values;
      for (const w of now.writes(out.values)) model.set(w.path, w.value);
      return out.settled;
    },
  };
}

/** What goes where one that is moved goes, so it can't be snapped to it: what is linked under it, and of a handle all its joints carry. `parts`: what draws that inside a placed scene. */
export function carriedWith(id: string): { nodes: Id[]; parts: THREE.Object3D[] } {
  const at = standing(id);
  if (!at) return { nodes: [], parts: [] };
  const chain = at.node.handle && handleChain(at.doc, at.node.id);
  const top = (chain && handleParts(chain).moved.at(-1)) || at.node.id;
  return isInside(id) ? { nodes: [], parts: drawnUnder(insideOf(id)!, top) } : { nodes: subtree(model.doc, top).map((n) => n.id), parts: [] };
}

// ── Made, and set ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The far end of what draws a part, in its own space: the middle of the side of its box furthest from its pivot, or, of one that slides, of the side it comes out by (a drawer's front). Undefined where nothing does. */
export function tipOf(id: Id): Vec3 | undefined {
  const group = sceneView.groupOf(id);
  if (!group) return undefined;
  group.updateWorldMatrix(true, true);
  const back = group.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  // What moves by a joint of its own past it isn't the part.
  const own = subtree(model.doc, id).filter((n) => n.id === id || !n.joint);
  for (const n of own) {
    if (model.doc.nodes[n.id]?.handle || ["light", "camera", "helper"].includes(model.doc.objects[n.object ?? ""]?.base.kind ?? "")) continue;
    for (const part of sceneView.partsOf(n.id)) {
      const geometry = (part as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!geometry?.getAttribute("position")?.count) continue;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      box.union(geometry.boundingBox!.clone().applyMatrix4(back.clone().multiply(part.matrixWorld)));
    }
  }
  if (box.isEmpty()) return undefined;
  const centre = box.getCenter(new THREE.Vector3());
  const joint = model.doc.nodes[id]?.joint;
  if (joint?.kind === "slide") {
    const out = new THREE.Vector3(...axisToWorld(ownAxis(joint, model.doc.nodes[id]!.transform.rotation))).multiplyScalar((joint.to ?? 1) + (joint.from ?? 0) < 0 ? -1 : 1);
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // From the box's middle out through the side it meets first.
    const far = Math.min(...(["x", "y", "z"] as const).map((k) => (Math.abs(out[k]) < 1e-6 ? Infinity : half[k] / Math.abs(out[k]))));
    return centre.addScaledVector(out, Number.isFinite(far) ? far : 0).toArray() as Vec3;
  }
  const sides = (["x", "y", "z"] as const).flatMap((k) => [box.min[k], box.max[k]].map((v) => centre.clone().setComponent("xyz".indexOf(k), v)));
  return sides.reduce((far, p) => (p.length() > far.length() ? p : far)).toArray() as Vec3;
}

/** Makes an IK handle for a part, selects it and takes Move, so the next drag is the arm's. Throws where nothing carries the part. */
export function createHandle(part: Id, options: { name?: string; joints?: number; at?: Vec3 } = {}): Id {
  const { id, writes } = newHandle(model.doc, part, { tip: tipOf(part), ...options });
  model.transact("Create IK Handle", () => writes.forEach((w) => model.set(w.path, w.value)));
  showHelpers();
  return id;
}
const partSelected = (): Id | null => {
  const id = selected.value.length === 1 ? selected.value[0]! : "";
  return model.doc.nodes[id] && !model.doc.nodes[id]!.handle && handleChain(model.doc, id, {}, { kind: "ik" }) ? id : null;
};
function createFromSelection(): void {
  const part = partSelected();
  if (!part) {
    const one = selected.value.length === 1 ? model.doc.nodes[selected.value[0]!] : undefined;
    return sayInside(one ? `Nothing that carries ${one.name} has a joint that can move: give the parts that should turn or slide one first (Hierarchy, Rotational Joint or Sliding Joint).` : "Select the part at the end of the arm, and Create IK Handle finds the joints that carry it.");
  }
  const id = createHandle(part);
  selection.set([id]);
  setTool("translate");
  sayInside(`${model.doc.nodes[id]!.name}: ${handleSays(model.doc, handleChain(model.doc, id)!)}`);
}
/** Makes an object a handle, or an object like the rest again. */
export function setHandle(id: Id, handle: NodeHandle | undefined): void {
  model.set(`node:${id}/handle`, handle, { label: handle ? "IK Handle" : "Remove IK Handle", merge: `handle:${id}` });
}
/** The joints that carry a node, the nearest first, and which of them a handle there turns; null where none can. */
export function handleReads(id: string): { all: { id: Id; name: string; moves: boolean; aims: boolean }[]; says: string } | null {
  const at = standing(id);
  const all = at && handleChain(at.doc, at.node.id, {}, { kind: "ik" });
  if (!at || !all) return null;
  const own = handleChain(at.doc, at.node.id)!;
  const { moved, turned } = handleParts(own);
  return { all: handleParts(all).moved.map((n) => ({ id: n, name: at.doc.nodes[n]!.name, moves: moved.includes(n), aims: turned.includes(n) })), says: handleSays(at.doc, own) };
}

// ── Marked in the views ──────────────────────────────────────────────────────────────────────────────────────────────

/** Pixels: the ring, and how near a press has to come. */
const RING = 9;
const NEAR = 14;
const IDLE = 0xf0b23e;
const flat = (color: number, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const PAINT = { dark: flat(0x14161a, 0.6), idle: flat(IDLE), under: flat(0xffd98a), held: flat(0xffffff) };
const pointer = (grow: number) => new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([RING + 2 - grow, -4 - grow * 1.5, 0, RING + 9 + grow * 2, 0, 0, RING + 2 - grow, 4 + grow * 1.5, 0], 3));
const SHAPE = {
  back: new THREE.CircleGeometry(RING + 1.5, 32),
  ring: new THREE.RingGeometry(RING - 2.2, RING, 32),
  dot: new THREE.CircleGeometry(2.4, 16),
  pointer: pointer(0),
  behind: pointer(1.2),
};
interface Mark {
  root: THREE.Group;
  painted: THREE.Mesh[];
  /** The pointer, which turns to the way the handle points as a view sees it. */
  way: THREE.Group;
  at: THREE.Matrix4;
}
const marks = new Map<string, Mark>();
const group = new THREE.Group();
group.name = "IK handles";

function makeMark(): Mark {
  const root = new THREE.Group();
  const way = new THREE.Group();
  const add = (to: THREE.Group, geometry: THREE.BufferGeometry, material: THREE.Material, order: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.layers.set(LAYER.overlay);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    to.add(mesh);
    return mesh;
  };
  add(root, SHAPE.back, PAINT.dark, 380);
  add(way, SHAPE.behind, PAINT.dark, 380);
  const painted = [add(root, SHAPE.ring, PAINT.idle, 381), add(root, SHAPE.dot, PAINT.idle, 381), add(way, SHAPE.pointer, PAINT.idle, 381)];
  root.add(way);
  return { root, painted, way, at: new THREE.Matrix4() };
}

/** The placement played over the views (Play Controls), which shows another pose than the scene has: its handles aside meanwhile. */
export const playedOver = ref<Id | null>(null);

/**
 * The handles to show: the open scene's, those of the scenes placed right in it, and one deeper while what holds it is
 * selected or opened: a street of houses would be all handles.
 */
function handlesShown(): string[] {
  const { doc } = model;
  const out: string[] = [];
  const within = (id: string) => opened.value.has(id) || selected.value.some((s) => s === id || s.startsWith(id + INSIDE));
  const inside = (id: string) => {
    for (const e of exposedIn(id)) {
      const at = insideOf(e.id);
      if (!at) continue;
      if (at.node.handle && !insideHidden(at)) out.push(e.id);
      if (e.opens && (within(id) || within(e.id))) inside(e.id);
    }
  };
  for (const node of Object.values(doc.nodes)) {
    const places = node.object ? doc.objects[node.object]?.base.kind === "scene" : false;
    if (!(node.handle || places) || !isPickable(doc, node) || (isolation.nodes && !isolation.nodes.has(node.id))) continue;
    if (node.handle) out.push(node.id);
    if (places && placedIn(doc, node) && drawnFromParts(doc, doc.objects[node.object!]!)) inside(node.id);
  }
  return out;
}
let listed: string[] = [];
let stale = true;
/** Has the views find the handles to show again at the next draw. */
export const handlesChanged = (): void => void (stale = true);

/** Where each stands, for the draw about to come: `on` false shows none. */
export function placeHandles(on: boolean): void {
  if (!group.parent) world.add(group);
  // While something is dragged, what there is to show stays; only where it stands changes.
  if (stale && !model.inProgress) {
    listed = handlesShown();
    stale = false;
  }
  const shown = on ? listed : [];
  for (const [id, mark] of marks) {
    if (shown.includes(id)) continue;
    mark.root.removeFromParent();
    marks.delete(id);
  }
  for (const id of shown) {
    const inside = isInside(id);
    const at = inside ? (playedOver.value && id.startsWith(playedOver.value + INSIDE) ? null : insideWorld(id)) : sceneView.groupOf(id)?.matrixWorld;
    let mark = marks.get(id);
    if (!mark) {
      marks.set(id, (mark = makeMark()));
      group.add(mark.root);
    }
    mark.root.visible = !!at;
    if (at) mark.at.copy(at);
    const paint = selected.value.includes(id) ? PAINT.held : id === handleUnder.value ? PAINT.under : PAINT.idle;
    for (const mesh of mark.painted) mesh.material = paint;
  }
}
/** World units a pixel, at a point of a view `height` pixels high. */
function pixelAt(camera: THREE.Camera, p: THREE.Vector3, height: number): number {
  if (camera instanceof THREE.PerspectiveCamera) return (2 * Math.abs(p.clone().applyMatrix4(camera.matrixWorldInverse).z) * Math.tan((camera.fov * Math.PI) / 360)) / height;
  const ortho = camera as THREE.OrthographicCamera;
  return (ortho.top - ortho.bottom) / ortho.zoom / height;
}
/** Faces the marks to a view about to be drawn, the same size in each. */
export function markHandles(view: View | null, renderer: WebGPURenderer): void {
  if (!view || !marks.size) return;
  const { camera } = view;
  const height = renderer.getViewport(new THREE.Vector4()).w || 1;
  const facing = camera.getWorldQuaternion(new THREE.Quaternion());
  const back = facing.clone().invert();
  const aim = new THREE.Vector3();
  for (const { root, way, at } of marks.values()) {
    root.position.setFromMatrixPosition(at);
    root.quaternion.copy(facing);
    root.scale.setScalar(pixelAt(camera, root.position, height));
    // It points along its own -Z, in Max's axes; seen end on, there is no way to show.
    aim.set(0, -1, 0).transformDirection(at).applyQuaternion(back);
    way.visible = Math.hypot(aim.x, aim.y) > 0.15;
    way.rotation.z = Math.atan2(aim.y, aim.x);
    root.updateMatrixWorld(true);
  }
}

// ── Pressed ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a view shows a point, in the page's pixels; null behind it. */
function onPage(view: number, p: THREE.Vector3): { x: number; y: number } | null {
  const v = viewports.value!;
  const rect = v.layout().find((l) => l.index === view)?.rect;
  if (!rect) return null;
  const box = v.renderer.domElement.getBoundingClientRect();
  const q = p.clone().project(v.views[view]!.camera);
  return Math.abs(q.z) <= 1 ? { x: box.left + rect.x + ((q.x + 1) / 2) * rect.width, y: box.top + rect.y + ((1 - q.y) / 2) * rect.height } : null;
}
/** The handle whose mark is under a press, the nearest of several; undefined for none. */
export function handleAt(event: { clientX: number; clientY: number }): string | undefined {
  const v = viewports.value;
  const view = marks.size ? v?.hitAt(event as PointerEvent)?.view : undefined;
  if (view === undefined) return undefined;
  const p = new THREE.Vector3();
  let best: { id: string; far: number } | undefined;
  for (const [id, mark] of marks) {
    const at = mark.root.visible && onPage(view, p.setFromMatrixPosition(mark.at));
    const far = at ? Math.hypot(at.x - event.clientX, at.y - event.clientY) : Infinity;
    if (far <= NEAR && far < (best?.far ?? Infinity)) best = { id, far };
  }
  return best?.id;
}
/** The open scene's handles inside a region of a view, in that view's own pixels. */
export function handlesIn(view: number, contains: (x: number, y: number) => boolean): Id[] {
  const v = viewports.value;
  const rect = v?.layout().find((l) => l.index === view)?.rect;
  if (!v || !rect) return [];
  const box = v.renderer.domElement.getBoundingClientRect();
  return [...marks].flatMap(([id, mark]) => {
    const at = !isInside(id) && mark.root.visible ? onPage(view, new THREE.Vector3().setFromMatrixPosition(mark.at)) : null;
    return at && contains(at.x - box.left - rect.x, at.y - box.top - rect.y) ? [id] : [];
  });
}
/** The handle the pointer is over, lit. */
export const handleUnder = ref<string>();
export function hoverHandle(event: PointerEvent): void {
  const v = viewports.value;
  if (!v || event.buttons) return;
  const id = v.pointerTool || v.mode ? undefined : handleAt(event);
  if (id === handleUnder.value) return;
  handleUnder.value = id;
  const canvas = v.renderer.domElement;
  canvas.style.cursor = id ? "pointer" : "";
  canvas.title = id ? handlePrompt(id) : "";
  v.requestRender();
}
/** What a handle is called and what it moves, for the pointer over it and the status bar. */
export function handlePrompt(id: string): string {
  const name = isInside(id) ? insideOf(id)?.path : model.doc.nodes[id]?.name;
  const reads = handleSet(id) && handleReads(id);
  return reads ? `${name}: ${reads.says}` : "";
}
/** The status bar's, of the handle under the pointer, or the one selected; while one is dragged, what stops it. */
export const handleLine = computed(() => {
  void docVersion.value;
  if (pullSays.value) return pullSays.value;
  const id = handleUnder.value ?? (selected.value.length === 1 ? selected.value[0]! : "");
  return id && handleSet(id) ? handlePrompt(id) : "";
});

/** Its action and what the marks follow; studio.ts calls it once the modules have loaded. */
export function registerHandles(): void {
  actions.register("ik.createHandle", createFromSelection, () => !!partSelected());
  watch([selected, handleUnder], () => (pullSays.value = ""));
  watch([docVersion, placedVersion, opened, selected, tool, playedOver, isolated], () => {
    handlesChanged();
    viewports.value?.requestRender();
  });
}
