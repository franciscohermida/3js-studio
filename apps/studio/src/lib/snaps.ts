// Max's snaps and axis constraints. Snaps Toggle (S) snaps what the mouse moves or makes to what
// the Grid and Snap Settings choose: Grid Points, Grid Lines, Pivot, Bounding Box, Vertex,
// Edge/Segment, Midpoint, Face and Center Face. 2D keeps to the grid, 2.5D lays a snap down onto
// the grid's plane, 3D takes it where it is. Angle Snap (A) turns in steps, Percent Snap
// (Shift+Ctrl+P) scales in steps. The axis constraints (F5 X, F6 Y, F7 Z, F8 cycling XY, YZ, ZX)
// keep the gizmo to an axis or a plane, and with Use Axis Constraints (Alt+F3) a snap moves
// only along them; - and = shrink and grow the gizmo. Each snap draws its own marker, as Max's do.
import { isPickable } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import * as THREE from "three";
import { ref, shallowRef, watch } from "vue";

import { LAYER, makeMarker } from "@3js-studio/viewport";

import { broughtWith } from "./follows.ts";
import { carriedWith } from "./ikHandles.ts";
import { isInside } from "./inside.ts";
import { actions, model, nodeIdOf, selected, viewports, world } from "./studio.ts";

export type SnapMode = "2d" | "2.5d" | "3d";
export type SnapTarget = "grid" | "gridLines" | "pivot" | "bbox" | "vertex" | "edge" | "midpoint" | "face" | "centerFace";
export type AxisConstraint = "x" | "y" | "z" | "xy" | "yz" | "zx" | null;

/** Every snap, in the order Max's Snaps tab lists them. */
export const SNAP_TARGETS: { id: SnapTarget; label: string }[] = [
  { id: "grid", label: "Grid Points" },
  { id: "gridLines", label: "Grid Lines" },
  { id: "pivot", label: "Pivot" },
  { id: "bbox", label: "Bounding Box" },
  { id: "vertex", label: "Vertex" },
  { id: "edge", label: "Edge/Segment" },
  { id: "midpoint", label: "Midpoint" },
  { id: "face", label: "Face" },
  { id: "centerFace", label: "Center Face" },
];

export const snapsOn = ref(false);
export const snapMode = useLocalStorage<SnapMode>("3js-studio:snap-mode", "3d");
const targetList = useLocalStorage<SnapTarget[]>("3js-studio:snap-targets", ["grid", "vertex"]);
export const snapTargets = ref<Set<SnapTarget>>(new Set(targetList.value));
watch(snapTargets, (t) => (targetList.value = [...t]));
export const angleSnap = ref(false);
export const percentSnap = ref(false);
export const axisConstraint = ref<AxisConstraint>(null);
/** Max's Options tab: angle and percent steps (5° and 10%), the snap radius in pixels (20), snapping to frozen objects, and keeping snaps to the axis constraint. */
/**
 * Use Axis Constraints starts off, as Max's does: a snapped drag goes straight to the snap point, whichever handle is held.
 * It started on here, and a vertex dragged by one axis only slid along it; the settings kept under
 * the old key come across with it turned off.
 */
const SNAP_DEFAULTS = { angle: 5, percent: 10, radius: 20, frozen: false, useAxisConstraints: false };
function earlierSnapOptions(): typeof SNAP_DEFAULTS {
  try {
    const kept = JSON.parse(localStorage.getItem("3js-studio:snap-options") ?? "null") as Partial<typeof SNAP_DEFAULTS> | null;
    return { ...SNAP_DEFAULTS, ...kept, useAxisConstraints: false };
  } catch {
    return SNAP_DEFAULTS;
  }
}
export const snapOptions = useLocalStorage("3js-studio:snap-options.v2", earlierSnapOptions(), { mergeDefaults: true });
/** Max's Grid and Snap Settings window, open or not. */
export const snapSettingsOpen = ref(false);

/** Where the cursor is: set by the viewports host on every move. */
export const pointer = shallowRef<{ clientX: number; clientY: number } | null>(null);

/** Max's world axes as three's: X stays, Max's Y is three's −Z, Max's Z is three's Y. */
const MAX_TO_THREE = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const THREE_TO_MAX = MAX_TO_THREE.clone().invert();

// The snap cursor: a marker per kind, drawn in Max's cyan (grid snaps in its yellow-orange, pivots green).
function markerTexture(kind: SnapTarget): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  g.strokeStyle = "#fff";
  g.lineWidth = 3;
  g.beginPath();
  if (kind === "vertex" || kind === "bbox") g.rect(7, 7, 18, 18);
  else if (kind === "pivot") {
    g.rect(7, 7, 18, 18);
    g.moveTo(16, 4), g.lineTo(16, 28), g.moveTo(4, 16), g.lineTo(28, 16);
  } else if (kind === "midpoint") {
    g.moveTo(16, 5), g.lineTo(27, 25), g.lineTo(5, 25), g.closePath();
  } else if (kind === "edge") {
    g.moveTo(5, 27), g.lineTo(27, 5), g.moveTo(7, 7), g.lineTo(25, 7), g.lineTo(25, 25);
  } else if (kind === "face") {
    g.moveTo(16, 6), g.lineTo(26, 24), g.lineTo(6, 24), g.closePath(), g.moveTo(16, 13), g.lineTo(16, 20);
  } else if (kind === "centerFace") {
    g.moveTo(16, 4), g.lineTo(28, 16), g.lineTo(16, 28), g.lineTo(4, 16), g.closePath();
  } else {
    g.moveTo(16, 5), g.lineTo(16, 27), g.moveTo(5, 16), g.lineTo(27, 16);
  }
  g.stroke();
  if (kind === "bbox") {
    g.fillStyle = "#fff";
    g.fillRect(13, 13, 6, 6);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const textures = new Map<SnapTarget, THREE.CanvasTexture>();
const { marker, show: showMarkerImage } = makeMarker(16, LAYER.overlay);
marker.name = "snap cursor";
marker.renderOrder = 400;
marker.visible = false;
let markerAdded = false;

/** What the snap in force is on, for the status bar; null when none. */
export const snappedTo = ref<SnapTarget | null>(null);

function showMarker(at: THREE.Vector3 | null, kind: SnapTarget | null) {
  if (!markerAdded) {
    world.add(marker);
    markerAdded = true;
  }
  marker.visible = !!at;
  snappedTo.value = at ? kind : null;
  if (at && kind) {
    marker.position.copy(at);
    if (!textures.has(kind)) textures.set(kind, markerTexture(kind));
    showMarkerImage(textures.get(kind)!, kind === "grid" || kind === "gridLines" ? 0xf0b23e : kind === "pivot" ? 0x8be07a : 0x5ec8f0);
  }
  viewports.value?.requestRender();
}

export const hideSnapMarker = () => showMarker(null, null);

type Candidate = { point: THREE.Vector3; kind: SnapTarget; d: number };
/** Cycle Active Snap Type (Alt+S): which of the snaps under the cursor is taken. */
let cycle = 0;

/**
 * The nearest snap to the cursor on screen within the snap radius, skipping `skip` (the objects
 * being moved) and any point within a hair of `skipPoints` (sub-objects being moved). Points
 * (vertices, pivots, box corners, midpoints) come first, then edges, then the face under the cursor.
 */
function nearestOnScreen(skip: Set<string>, skipPoints: THREE.Vector3[], ownPoints: THREE.Vector3[]): Candidate | null {
  const v = viewports.value;
  const p = pointer.value;
  if (!v || !p) return null;
  const at = v.hitAt(p as PointerEvent);
  if (!at) return null;
  const view = v.views[at.view]!;
  const camera = view.camera;
  const rect = v.layout().find((l) => l.index === at.view)?.rect;
  if (!rect) return null;
  const radius = snapOptions.value.radius;
  const toScreen = (w: THREE.Vector3) => {
    const q = w.clone().project(camera);
    return { x: ((q.x + 1) / 2) * rect.width, y: ((1 - q.y) / 2) * rect.height, front: q.z > -1 && q.z < 1 };
  };
  const hair = (view.halfHeight / rect.height) * 0.5;
  // In a shaded view what lies behind the surface under the cursor is hidden, so it isn't snapped to.
  const eye = at.ray.origin;
  const surface = view.shading === "wireframe" ? null : faceUnder(at.ray, skip);
  const reach = surface ? surface.distance + hair * 4 : Infinity;
  const hidden = (w: THREE.Vector3) => w.distanceTo(eye) > reach;
  const moving = (w: THREE.Vector3) => skipPoints.some((s) => s.distanceTo(w) < hair);
  const skipped = (w: THREE.Vector3) => hidden(w) || moving(w);
  const points: Candidate[] = [];
  let edge: Candidate | null = null;
  const consider = (w: THREE.Vector3, kind: SnapTarget) => {
    const s = toScreen(w);
    if (!s.front || skipped(w)) return;
    const d = Math.hypot(s.x - at.x, s.y - at.y);
    if (d <= radius) points.push({ point: w.clone(), kind, d });
  };
  const targets = snapTargets.value;
  const sphere = new THREE.Sphere();
  const w = new THREE.Vector3();
  const w2 = new THREE.Vector3();
  const onRay = new THREE.Vector3();
  const onSegment = new THREE.Vector3();
  const nodeShown = (id: string) => {
    const node = model.doc.nodes[id];
    if (!node) return true;
    return snapOptions.value.frozen ? !node.hidden : isPickable(model.doc, node);
  };
  const moved = movedParts(skip);
  // The object being edited is skipped (it changes under the drag); its parts that stay put are given instead.
  if (targets.has("vertex")) for (const own of ownPoints) consider(own, "vertex");
  v.scene.traverse((o) => {
    const isMesh = o instanceof THREE.Mesh && o.layers.isEnabled(LAYER.content);
    const isEdges = o instanceof THREE.LineSegments && o.layers.isEnabled(LAYER.edges);
    if ((!isMesh && !isEdges) || !o.visible || o.userData.helper) return;
    const id = nodeIdOf(o);
    if (!id || skip.has(id) || moved.has(o) || !nodeShown(id)) return;
    for (let p2: THREE.Object3D | null = o; p2; p2 = p2.parent) if (!p2.visible) return;
    const geometry = (o as THREE.Mesh).geometry as THREE.BufferGeometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    sphere.copy(geometry.boundingSphere!).applyMatrix4(o.matrixWorld);
    const c = toScreen(sphere.center);
    const reach = (sphere.radius / view.halfHeight) * rect.height;
    const near = Math.hypot(c.x - at.x, c.y - at.y) <= reach + radius;
    if (isMesh) {
      if (targets.has("pivot")) consider(o.parent?.parent?.getWorldPosition(w) ?? o.getWorldPosition(w), "pivot");
      if (targets.has("bbox")) {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const b = geometry.boundingBox!;
        for (let i = 0; i < 8; i++) consider(w.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld), "bbox");
      }
      if (!near || !targets.has("vertex")) return;
      // Only meshes whose bounds reach the cursor are searched vertex by vertex.
      const position = geometry.getAttribute("position");
      // Not the vertices an occlusion bake added to a big face (packages/cook vertexBake.ts, after the mesh's own).
      const own = Math.min(position.count, (geometry.userData.ownVertices as number | undefined) ?? position.count);
      for (let i = 0; i < own; i++) consider(w.fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld), "vertex");
      return;
    }
    // A shape's knots are its vertices, as Max's Vertex snap takes a spline's (they snapped to nothing, 2026-12-11).
    const knots = geometry.userData.knots as Float32Array | undefined;
    if (near && knots && targets.has("vertex")) for (let i = 0; i + 2 < knots.length; i += 3) consider(w.set(knots[i]!, knots[i + 1]!, knots[i + 2]!).applyMatrix4(o.matrixWorld), "vertex");
    // A mesh's polygon edges (what wireframe draws) give edges and their midpoints, without the triangulation's diagonals.
    if (!near || (!targets.has("edge") && !targets.has("midpoint"))) return;
    const position = geometry.getAttribute("position");
    // Segments are pairs of the index when there is one, else of the positions.
    const index = geometry.getIndex();
    const ends = index ? index.count : position.count;
    for (let i = 0; i + 1 < ends; i += 2) {
      w.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(o.matrixWorld);
      w2.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(o.matrixWorld);
      // An edge that moves with the vertices being moved would snap to itself.
      if (skipPoints.length && (moving(w) || moving(w2))) continue;
      if (targets.has("midpoint")) consider(w.clone().add(w2).multiplyScalar(0.5), "midpoint");
      if (!targets.has("edge")) continue;
      at.ray.distanceSqToSegment(w, w2, onRay, onSegment);
      const s = toScreen(onSegment);
      if (!s.front || skipped(onSegment)) continue;
      const d = Math.hypot(s.x - at.x, s.y - at.y);
      if (d <= radius && (!edge || d < edge.d)) edge = { point: onSegment.clone(), kind: "edge", d };
    }
  });
  if (points.length) {
    // Alt+S takes the next snap among those under the cursor, nearest first.
    // On a tie (a box corner is also a vertex) the more specific snap wins.
    const rank = (k: SnapTarget) => ["vertex", "midpoint", "pivot", "centerFace", "bbox"].indexOf(k);
    points.sort((a, b) => a.d - b.d || rank(a.kind) - rank(b.kind));
    return points[cycle % points.length]!;
  }
  if (edge) return edge;
  if (targets.has("face") || targets.has("centerFace")) {
    const hit = faceUnder(at.ray, skip, moving);
    if (hit) {
      if (targets.has("centerFace") && hit.face) {
        const g = (hit.object as THREE.Mesh).geometry.getAttribute("position");
        const centre = new THREE.Vector3();
        for (const i of [hit.face.a, hit.face.b, hit.face.c]) centre.add(w.fromBufferAttribute(g, i).applyMatrix4(hit.object.matrixWorld));
        centre.divideScalar(3);
        const s = toScreen(centre);
        if (Math.hypot(s.x - at.x, s.y - at.y) <= radius) return { point: centre, kind: "centerFace", d: 0 };
      }
      if (targets.has("face")) return { point: hit.point.clone(), kind: "face", d: 0 };
    }
  }
  return null;
}

/** What moves with the objects moved inside placements: the rest of the placement stays put, and is snapped to. */
const movedParts = (skip: Set<string>): Set<THREE.Object3D> => new Set([...skip].filter(isInside).flatMap((id) => carriedWith(id).parts));

const raycaster = new THREE.Raycaster();
/** The nearest surface the ray meets, not one being moved (nor, given `moving`, a face with a vertex being moved). */
function faceUnder(ray: THREE.Ray, skip: Set<string>, moving?: (w: THREE.Vector3) => boolean): THREE.Intersection | null {
  const corner = new THREE.Vector3();
  const v = viewports.value;
  if (!v) return null;
  raycaster.ray.copy(ray);
  raycaster.layers.set(LAYER.content);
  const hits = raycaster.intersectObject(v.scene, true);
  const moved = movedParts(skip);
  return (
    hits.find((h) => {
      if (!(h.object instanceof THREE.Mesh) || h.object.userData.helper) return false;
      const id = nodeIdOf(h.object);
      if (!id || skip.has(id) || moved.has(h.object)) return false;
      if (moving && h.face) {
        const g = (h.object as THREE.Mesh).geometry.getAttribute("position");
        if ([h.face.a, h.face.b, h.face.c].some((i) => moving(corner.fromBufferAttribute(g, i).applyMatrix4(h.object.matrixWorld)))) return false;
      }
      for (let p: THREE.Object3D | null = h.object; p; p = p.parent) if (!p.visible) return false;
      return true;
    }) ?? null
  );
}

/**
 * The grid snaps keep to: the active grid (a Grid helper, Max's Activate Grid) in its own frame and spacing, else the
 * home grid in Max's world. Points are taken into the grid's Max-like space (its plane XY, its normal Z) and back.
 */
function gridSpace(): { toGrid: THREE.Matrix4; toWorld: THREE.Matrix4; spacing: number } {
  const active = viewports.value?.activeGrid;
  if (!active) return { toGrid: THREE_TO_MAX, toWorld: MAX_TO_THREE, spacing: viewports.value?.gridSpacing ?? 10 };
  const toWorld = active.frame.clone().multiply(MAX_TO_THREE);
  return { toGrid: toWorld.clone().invert(), toWorld, spacing: active.spacing > 0 ? active.spacing : (viewports.value?.gridSpacing ?? 10) };
}

/** The nearest grid point to `p`, or with `lines` the nearest point on a grid line, on the grid in use. */
function gridPoint(p: THREE.Vector3, _spacing: number, lines = false): THREE.Vector3 {
  const { toGrid, toWorld, spacing } = gridSpace();
  const m = p.clone().applyMatrix4(toGrid);
  const x = Math.round(m.x / spacing) * spacing;
  const y = Math.round(m.y / spacing) * spacing;
  if (!lines) [m.x, m.y] = [x, y];
  else if (Math.abs(x - m.x) < Math.abs(y - m.y)) m.x = x;
  else m.y = y;
  if (snapMode.value === "3d" && !lines) m.z = Math.round(m.z / spacing) * spacing;
  if (snapMode.value !== "3d") m.z = 0;
  return m.applyMatrix4(toWorld);
}

/** 2.5D: a snap laid onto the grid's plane (the home grid's Max world Z = 0, or the active grid's own), straight down. */
function onGridPlane(p: THREE.Vector3): THREE.Vector3 {
  const { toGrid, toWorld } = gridSpace();
  const m = p.clone().applyMatrix4(toGrid);
  m.z = 0;
  return m.applyMatrix4(toWorld);
}

/**
 * Where a point being moved or made goes with snaps on: the nearest snap under the cursor, else
 * the nearest grid point or line; null when snaps are off or nothing is near.
 */
export function snapPoint(p: THREE.Vector3, skip = new Set<string>(), skipPoints: THREE.Vector3[] = [], ownPoints: THREE.Vector3[] = []): THREE.Vector3 | null {
  if (!snapsOn.value) return null;
  const near = snapMode.value === "2d" ? null : nearestOnScreen(skip, skipPoints, ownPoints);
  if (near) {
    const at = snapMode.value === "2.5d" ? onGridPlane(near.point) : near.point;
    showMarker(at, near.kind);
    return at;
  }
  const spacing = viewports.value?.gridSpacing ?? 10;
  if (snapTargets.value.has("grid") || snapTargets.value.has("gridLines")) {
    const points = snapTargets.value.has("grid");
    const g = gridPoint(p, spacing, !points);
    showMarker(g, points ? "grid" : "gridLines");
    return g;
  }
  hideSnapMarker();
  return null;
}

/**
 * Snaps the gizmo's proxy while it moves the selection, or sub-objects: its position goes to the snap point; with Use
 * Axis Constraints, only along the dragged axes. A mesh's sub-objects give the points being moved (`moving`): the rest
 * of the object stays a target. A spline's give the knots that stay put (`own`) in place of the object, whose drawing
 * (an Extrude's above it, say) changes under the drag: before, its own knots were never a target (2026-12-11).
 * Answers whether something was snapped to.
 */
export function snapProxy(proxy: THREE.Object3D, draggedAxis: string | null, { moving = [], own = null }: { moving?: THREE.Vector3[]; own?: THREE.Vector3[] | null } = {}): boolean {
  const target = snapPoint(proxy.position, new Set(moving.length && !own ? [] : [...selected.value, ...selected.value.flatMap((id) => carriedWith(id).nodes), ...broughtWith(selected.value)]), moving, own ?? []);
  if (!target || !draggedAxis) return false;
  const allowed = draggedAxis.toLowerCase();
  const delta = target.clone().sub(proxy.position).applyQuaternion(proxy.quaternion.clone().invert());
  if (snapOptions.value.useAxisConstraints && allowed !== "xyz") {
    if (!allowed.includes("x")) delta.x = 0;
    if (!allowed.includes("y")) delta.y = 0;
    if (!allowed.includes("z")) delta.z = 0;
  }
  proxy.position.add(delta.applyQuaternion(proxy.quaternion));
  proxy.updateMatrixWorld(true);
  return true;
}

/** The one ring Rotate has on a jointed part, whose joint is its constraint (transform.ts); null where there is none. */
export const jointRing = shallowRef<"x" | "y" | "z" | null>(null);

/** Shows only the handles the axis constraint allows, and the gizmo's snapping steps. */
export function applyToGizmo(): void {
  const controls = viewports.value?.gizmo.controls;
  if (!controls) return;
  const c = jointRing.value ?? axisConstraint.value;
  controls.showX = !c || c.includes("x");
  controls.showY = !c || c.includes("y");
  controls.showZ = !c || c.includes("z");
  controls.showXY = !c || c === "xy";
  controls.showYZ = !c || c === "yz";
  controls.showXZ = !c || c === "zx";
  controls.showXYZE = !c;
  // A press on what Move takes, or anywhere with the selection locked, drags it under the same constraint; with none, by
  // the handle used last (Max's constraint follows the handle). Move also keeps a constraint let go.
  const held = c && { x: "X", y: "Y", z: "Z", xy: "XY", yz: "YZ", zx: "XZ" }[c];
  viewports.value!.heldAxis = held;
  if (held) viewports.value!.grabAxis.translate = held;
  controls.rotationSnap = angleSnap.value ? THREE.MathUtils.degToRad(snapOptions.value.angle) : null;
  controls.scaleSnap = percentSnap.value ? snapOptions.value.percent / 100 : null;
  viewports.value?.requestRender();
}

watch([axisConstraint, angleSnap, percentSnap, () => snapOptions.value.angle, () => snapOptions.value.percent], applyToGizmo);
watch(snapsOn, (on) => {
  if (on) return;
  hideSnapMarker();
  cycle = 0;
});

const PLANES: AxisConstraint[] = ["xy", "yz", "zx"];
const constrain = (c: AxisConstraint) => () => (axisConstraint.value = axisConstraint.value === c ? null : c);

/** Registers the snap and constraint actions; studio.ts calls it once it has loaded (the two import each other). */
export function registerSnapActions(): void {
  actions.register("snaps.toggle", () => (snapsOn.value = !snapsOn.value));
  actions.register("snaps.angle", () => (angleSnap.value = !angleSnap.value));
  actions.register("snaps.percent", () => (percentSnap.value = !percentSnap.value));
  actions.register("snaps.cycleMode", () => (snapMode.value = snapMode.value === "2d" ? "2.5d" : snapMode.value === "2.5d" ? "3d" : "2d"));
  actions.register("snaps.cycleActive", () => cycle++);
  actions.register("snaps.settings", () => (snapSettingsOpen.value = !snapSettingsOpen.value));
  actions.register("snaps.useAxisConstraints", () => (snapOptions.value = { ...snapOptions.value, useAxisConstraints: !snapOptions.value.useAxisConstraints }));
  actions.register("snaps.frozen", () => (snapOptions.value = { ...snapOptions.value, frozen: !snapOptions.value.frozen }));
  actions.register("constrain.x", constrain("x"));
  actions.register("constrain.y", constrain("y"));
  actions.register("constrain.z", constrain("z"));
  actions.register("constrain.planes", () => {
    const at = PLANES.indexOf(axisConstraint.value);
    axisConstraint.value = PLANES[(at + 1) % PLANES.length]!;
  });
  actions.register("gizmo.smaller", () => {
    const c = viewports.value?.gizmo.controls;
    if (c) c.size = Math.max(0.2, c.size / 1.15);
    viewports.value?.requestRender();
  });
  actions.register("gizmo.bigger", () => {
    const c = viewports.value?.gizmo.controls;
    if (c) c.size = Math.min(5, c.size * 1.15);
    viewports.value?.requestRender();
  });
}
