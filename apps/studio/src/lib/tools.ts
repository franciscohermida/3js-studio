// Max's object tools from the main toolbar and the Tools menu: Mirror, Align (Alt+A, then a click
// on the object to align to), Array, and the Transform Type-In (F12). Each opens a window whose
// settings show live in the views (Mirror and Array as the copies they will make); OK keeps the
// result as one undo step, Cancel takes it back. Axes are Max's world axes (Z up).
import { type Id, subtree } from "@3js-studio/scene";
import * as THREE from "three";
import { reactive, ref } from "vue";

import { cloneAt, type CloneMode } from "./clone.ts";
import { sceneView, viewports, world } from "./studio.ts";
import { pickingTarget, pickPrompt } from "./picking.ts";
import { handleSet } from "./ikHandles.ts";
import { isInside, sayInside } from "./inside.ts";
import { localUnder, selectedRoots, worldOf } from "./organise.ts";
import { actions, model, objectOf, partsOf, selected, selection } from "./studio.ts";
import { applyOffset, centerMode, maxTransformOf, placeAt, rootsOf, setAbsolute, type TransformKind } from "./transform.ts";

/** Where one stands in the world, one inside a placed scene too. */
const standsAt = (id: string): THREE.Matrix4 => (isInside(id) && objectOf(id)?.matrixWorld.clone()) || worldOf(id);

/** Max's world axes as directions in three's: X stays, Max's Y is three's −Z, Max's Z is three's Y. */
const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)];
const MAX_AXIS: Record<string, number> = { x: 0, y: 1, z: 2 };
export type MirrorAxis = "x" | "y" | "z" | "xy" | "yz" | "zx";
export type CloneChoice = "none" | CloneMode;

/** The point a set of roots turns about: its own pivot each (Pivot Point Center), or the middle of their box. */
function centreOf(ids: Id[]): THREE.Vector3 {
  const box = new THREE.Box3();
  for (const id of ids) for (const part of partsOf(id)) box.expandByObject(part);
  if (box.isEmpty()) for (const id of ids) box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(worldOf(id)));
  return box.getCenter(new THREE.Vector3());
}

/** A world change applied to each root: about each pivot, or about the selection's centre. */
function about(ids: Id[], starts: THREE.Matrix4[], change: (pivot: THREE.Vector3) => THREE.Matrix4): THREE.Matrix4[] {
  const shared = centreOf(ids);
  return starts.map((start) => {
    const pivot = centerMode.value === "pivot" ? new THREE.Vector3().setFromMatrixPosition(start) : shared;
    return change(pivot).multiply(start);
  });
}

const around = (pivot: THREE.Vector3, m: THREE.Matrix4) => new THREE.Matrix4().makeTranslation(pivot).multiply(m).multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate()));

/**
 * A session of a tool: the roots it acts on, where they started, and its preview, which stays out of
 * the document until OK: the roots' drawing moved where they would go, or ghosts of them where copies
 * would be (as Shift+drag cloning shows them). OK writes it in one undo step; Cancel only redraws.
 */
interface Session {
  label: string;
  ids: Id[];
  starts: THREE.Matrix4[];
  /** The roots moved, each to its world matrix (Mirror without a copy, Align). */
  moved: THREE.Matrix4[] | null;
  /** Copies: for each copy, each root's world matrix, and how they are made (Mirror's copy, Array). */
  copies: { mode: CloneMode; places: THREE.Matrix4[][] } | null;
  /** Align with an IK handle or something inside a placed scene: their preview is the edit itself, so that what they move is seen to, and Cancel undoes it. `written`: there is one to undo. */
  live?: { written: boolean };
}
let session: Session | null = null;

const ghosts = new THREE.Group();
ghosts.name = "tool preview ghosts";
let ghostsAdded = false;

function start(label: string, ids = selectedRoots(), live = false): boolean {
  if (model.inProgress) return false;
  if (!ids.length) {
    if (selected.value.some(isInside)) sayInside(`${label} doesn't take what is inside a placed scene: do it in that scene (Open Scene).`);
    return false;
  }
  session = { label, ids, starts: ids.map(standsAt), moved: null, copies: null, ...(live && { live: { written: false } }) };
  // Any other edit accepts the window first; undo cancels it; a new document closes it.
  model.session = { commit: () => closeTools(true), cancel: () => closeTools(false), dropped: () => closeTools(null) };
  return true;
}

/** Takes the preview away: the roots drawn where the document has them, no ghosts. */
function reset(s: Session) {
  ghosts.clear();
  if (s.live?.written) {
    model.history.undo();
    s.live.written = false;
  }
  if (s.moved) sceneView.redraw(s.ids.flatMap((id) => (model.doc.nodes[id] ? subtree(model.doc, id).map((n) => n.id) : [])));
  s.moved = null;
  s.copies = null;
  viewports.value?.requestRender();
}

/** The roots brought to their places as one edit, which the window being open doesn't take for somebody else's. */
function writeMoves(s: Session, places: THREE.Matrix4[], kinds: TransformKind[]) {
  const { session: mine } = model;
  model.session = null;
  let changes = 0;
  const stop = model.onChange((c) => (changes += c.length));
  try {
    model.transact(s.label, () => s.ids.forEach((id, r) => kinds.forEach((kind) => placeAt(id, places[r]!, kind, { label: s.label }))));
  } catch (error) {
    sayInside(error instanceof Error ? error.message : String(error));
  } finally {
    stop();
    model.session = mine;
  }
  s.live!.written = changes > 0;
}

/** The roots drawn at their new places (their drawing only; the document is written on OK). */
function previewMoves(s: Session, places: THREE.Matrix4[]) {
  s.moved = places;
  s.ids.forEach((id, r) => {
    const group = sceneView.groupOf(id);
    if (!group) return;
    const t = localUnder(model.doc.nodes[id]!.parent, places[r]!);
    group.position.fromArray(t.position);
    group.quaternion.fromArray(t.rotation);
    group.scale.fromArray(t.scale);
    group.updateMatrixWorld(true);
  });
  viewports.value?.requestRender();
}

/** Ghosts of the roots (with what is linked under them) at each copy's places. */
function previewCopies(s: Session, mode: CloneMode, places: THREE.Matrix4[][]) {
  if (!ghostsAdded) {
    world.add(ghosts);
    ghostsAdded = true;
  }
  s.copies = { mode, places };
  for (const copy of places)
    s.ids.forEach((id, r) => {
      const group = sceneView.groupOf(id);
      if (!group) return;
      const ghost = group.clone(true);
      // Not a node: nothing in it is picked or named as one; it shares geometry and materials with the root.
      ghost.traverse((o) => delete o.userData.studioId);
      ghost.matrixAutoUpdate = false;
      ghost.matrix.copy(copy[r]!);
      ghosts.add(ghost);
    });
  ghosts.updateMatrixWorld(true);
  viewports.value?.requestRender();
}

/** Closes whichever tool window is open: OK, Cancel, or null when the document was replaced under it (nothing to write). */
function closeTools(ok: boolean | null) {
  mirror.open = false;
  array.open = false;
  align.open = false;
  align.target = null;
  if (ok === null) {
    if (session) reset(session);
    session = null;
  } else finish(ok);
}

function finish(ok: boolean) {
  const s = session;
  if (!s) return;
  session = null;
  if (model.session) model.session = null;
  const { moved, copies } = s;
  if (s.live && ok) return;
  reset(s);
  if (!ok || (!moved && !copies)) return;
  let made: Id[] = [];
  model.transact(s.label, () => {
    if (moved) s.ids.forEach((id, r) => model.set(`node:${id}/transform`, localUnder(model.doc.nodes[id]!.parent, moved[r]!)));
    if (copies) made = cloneAt(s.ids, copies.mode, copies.places);
  });
  if (made.length) selection.set(made);
}

// Mirror ----------------------------------------------------------------------------------------

export const mirror = reactive({ open: false, axis: "x" as MirrorAxis, offset: 0, clone: "none" as CloneChoice });

function mirrorPreview() {
  const s = session;
  if (!s) return;
  reset(s);
  const axes = [...mirror.axis].map((a) => MAX_AXIS[a]!);
  const places = about(s.ids, s.starts, (pivot) => {
    const scale = new THREE.Vector3(1, 1, 1);
    const shift = new THREE.Vector3();
    for (const a of axes) {
      // A reflection across the plane square to the axis, then the offset along it.
      const d = AXES[a]!;
      scale.multiply(new THREE.Vector3(d.x ? -1 : 1, d.y ? -1 : 1, d.z ? -1 : 1));
      shift.addScaledVector(d, mirror.offset);
    }
    return new THREE.Matrix4().makeTranslation(shift).multiply(around(pivot, new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z)));
  });
  if (mirror.clone === "none") previewMoves(s, places);
  else previewCopies(s, mirror.clone, [places]);
}

export function openMirror(): void {
  if (mirror.open || !start("Mirror")) return;
  mirror.open = true;
  mirrorPreview();
}
export const updateMirror = () => mirrorPreview();
export function closeMirror(ok: boolean): void {
  mirror.open = false;
  finish(ok);
}

// Array -----------------------------------------------------------------------------------------

type V3 = [number, number, number];
export const array = reactive({
  open: false,
  move: [10, 0, 0] as V3,
  rotate: [0, 0, 0] as V3,
  scale: [100, 100, 100] as V3,
  clone: "instance" as CloneMode,
  counts: [10, 1, 1] as V3,
  row2: [0, 10, 0] as V3,
  row3: [0, 0, 10] as V3,
});
/** Max's Total in Array, and the most this makes at once. */
export const arrayTotal = () => array.counts[0] * Math.max(1, array.counts[1]) * Math.max(1, array.counts[2]);
const ARRAY_LIMIT = 2000;

const maxVector = (v: V3) => AXES[0]!.clone().multiplyScalar(v[0]).addScaledVector(AXES[1]!, v[1]).addScaledVector(AXES[2]!, v[2]);

function arrayPreview() {
  const s = session;
  if (!s) return;
  reset(s);
  if (arrayTotal() > ARRAY_LIMIT) return;
  const rad = THREE.MathUtils.degToRad;
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(array.rotate[0]), rad(array.rotate[2]), -rad(array.rotate[1]), "XYZ"));
  const size = array.scale.map((v) => v / 100);
  const places: THREE.Matrix4[][] = [];
  for (let k = 0; k < Math.max(1, array.counts[2]); k++)
    for (let j = 0; j < Math.max(1, array.counts[1]); j++)
      for (let i = 0; i < array.counts[0]; i++) {
        if (!i && !j && !k) continue;
        // Each step moves, turns and scales once more (about the pivot or the centre), and each row is offset as a whole.
        const offset = maxVector(array.row2).multiplyScalar(j).add(maxVector(array.row3).multiplyScalar(k));
        places.push(
          about(s.ids, s.starts, (pivot) => {
            let m = new THREE.Matrix4();
            const step = new THREE.Matrix4().makeTranslation(maxVector(array.move)).multiply(around(pivot, new THREE.Matrix4().compose(new THREE.Vector3(), turn, new THREE.Vector3(size[0], size[2], size[1]))));
            for (let n = 0; n < i; n++) m = step.clone().multiply(m);
            return new THREE.Matrix4().makeTranslation(offset).multiply(m);
          }),
        );
      }
  previewCopies(s, array.clone, places);
}

export function openArray(): void {
  if (array.open || !start("Array")) return;
  array.open = true;
  arrayPreview();
}
export const updateArray = () => arrayPreview();
export const arrayTooMany = () => arrayTotal() > ARRAY_LIMIT;
export function closeArray(ok: boolean): void {
  array.open = false;
  finish(ok);
}

// Align -----------------------------------------------------------------------------------------

export type AlignPoint = "min" | "center" | "pivot" | "max";
export const align = reactive({
  open: false,
  target: null as Id | null,
  position: [true, true, true] as [boolean, boolean, boolean],
  current: "center" as AlignPoint,
  onto: "center" as AlignPoint,
  orientation: [false, false, false] as [boolean, boolean, boolean],
  scale: [false, false, false] as [boolean, boolean, boolean],
});
/** While set, the next click in the views picks Align's target (studio.ts asks it first). */

/** A node's box in Max's world axes (min and max per axis), and its pivot there. */
function maxBox(id: Id, world: THREE.Matrix4): { min: number[]; max: number[]; pivot: number[] } {
  const box = new THREE.Box3();
  for (const part of partsOf(id)) box.expandByObject(part);
  const p = new THREE.Vector3().setFromMatrixPosition(world);
  const toMax = (v: THREE.Vector3) => [v.x, -v.z, v.y];
  if (box.isEmpty()) box.expandByPoint(p);
  const a = toMax(box.min);
  const b = toMax(box.max);
  return { min: a.map((v, k) => Math.min(v, b[k]!)), max: a.map((v, k) => Math.max(v, b[k]!)), pivot: toMax(p) };
}
const pointOf = (b: ReturnType<typeof maxBox>, which: AlignPoint, k: number) => (which === "min" ? b.min[k]! : which === "max" ? b.max[k]! : which === "pivot" ? b.pivot[k]! : (b.min[k]! + b.max[k]!) / 2);

function alignPreview() {
  const s = session;
  const target = align.target;
  if (!s || !target) return;
  reset(s);
  const targetWorld = standsAt(target);
  const onto = maxBox(target, targetWorld);
  const tq = new THREE.Quaternion();
  const ts = new THREE.Vector3();
  targetWorld.decompose(new THREE.Vector3(), tq, ts);
  const places = s.ids.map((id, r) => {
    const startWorld = s.starts[r]!;
    // The box as it is at the start (the roots were just put back there).
    const mine = maxBox(id, startWorld);
    const shift = new THREE.Vector3();
    for (let k = 0; k < 3; k++) if (align.position[k]) shift.addScaledVector(AXES[k]!, pointOf(onto, align.onto, k) - pointOf(mine, align.current, k));
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    startWorld.decompose(p, q, sc);
    // Orientation: all three axes take the target's turn; one or two line up those local axes with the target's.
    const on = align.orientation.filter(Boolean).length;
    if (on === 3) q.copy(tq);
    else if (on) {
      const local = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)];
      for (let k = 0; k < 3; k++) {
        if (!align.orientation[k]) continue;
        const from = local[k]!.clone().applyQuaternion(q);
        const to = local[k]!.clone().applyQuaternion(tq);
        q.premultiply(new THREE.Quaternion().setFromUnitVectors(from, to));
      }
    }
    // Match Scale, per local axis (Max's X, Y, Z are three's x, z, y).
    const threeAxis = [0, 2, 1];
    for (let k = 0; k < 3; k++) if (align.scale[k]) sc.setComponent(threeAxis[k]!, ts.getComponent(threeAxis[k]!));
    return new THREE.Matrix4().compose(p.add(shift), q, sc);
  });
  if (!s.live) return previewMoves(s, places);
  const kinds: TransformKind[] = [...(align.position.some(Boolean) ? ["position" as const] : []), ...(align.orientation.some(Boolean) ? ["rotation" as const] : []), ...(align.scale.some(Boolean) ? ["scale" as const] : [])];
  writeMoves(s, places, kinds);
}

/** Alt+A: the next click picks the object to align to; then the Align window opens. */
export function startAlign(): void {
  // What is inside a placed scene is brought to its place too, and a handle by its joints.
  const ids = rootsOf(selected.value).filter((id) => objectOf(id));
  if (align.open || !ids.length) return;
  pickPrompt.value = "Pick the object to align the selection to (right click or Esc to stop)";
  pickingTarget.value = (id) => {
    pickingTarget.value = null;
    pickPrompt.value = "";
    if (!id || ids.includes(id) || !start("Align", ids, ids.some((own) => isInside(own) || handleSet(own)))) return;
    align.target = id;
    align.open = true;
    alignPreview();
  };
}
export const updateAlign = () => alignPreview();
export function closeAlign(ok: boolean): void {
  align.open = false;
  align.target = null;
  finish(ok);
}

// Transform Type-In -----------------------------------------------------------------------------

/** F12: Max's Transform Type-In window, for the move, rotation or scale in use. */
export const typeInOpen = ref(false);

/** The one selected object's values for the kind in use, in Max's units; null with none or several selected. */
export function typeInValues(kind: TransformKind): number[] | null {
  return selected.value.length === 1 ? (maxTransformOf(selected.value[0]!)?.[kind] ?? null) : null;
}
export function typeInAbsolute(kind: TransformKind, axis: 0 | 1 | 2, value: number): void {
  if (selected.value.length === 1) setAbsolute(selected.value[0]!, kind, axis, value);
}
/** The Offset fields show what has been added since the window opened; each change applies only the difference. */
export const offsetShown = reactive({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [0, 0, 0] } as Record<TransformKind, number[]>);
export function applyOffsetTypeIn(kind: TransformKind, axis: 0 | 1 | 2, value: number): void {
  const delta = value - offsetShown[kind][axis]!;
  offsetShown[kind][axis] = value;
  applyOffset(kind, axis, delta);
}

/** Registers the tools' actions; studio.ts calls it once it has loaded (the two import each other). */
export function registerTools(): void {
  actions.register("tool.mirror", openMirror);
  actions.register("tool.array", openArray);
  actions.register("tool.align", startAlign);
  actions.register("transform.typeIn", () => (typeInOpen.value = !typeInOpen.value));
}
