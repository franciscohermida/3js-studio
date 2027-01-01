// Utilities > Check Scene: what is wrong or heavy in the scene that is open, asked for by a person (CheckPanel.vue) or an agent
// (`mesh_check` with `scene`). The page only reads the scene, a few milliseconds at a time (collect.ts); a worker measures the shapes
// (check.worker.ts); findings.ts puts it in words. The answer stays until the next check, and knows when the scene has changed since.
import { metresPerUnit, newId, subtree } from "@3js-studio/scene";
import { LAYER, makeDots } from "@3js-studio/viewport";
import * as THREE from "three";
import { computed, ref, shallowRef, watch } from "vue";
import { currentTime } from "../animation.ts";
import { materialsSettled, wholeScene } from "../settled.ts";
import { rowsOf, selectionAt } from "../stacks.ts";
import { deleteNodes, editVersion, model, sceneView, selection, viewports, world } from "../studio.ts";
import { collect } from "./collect.ts";
import { type Finding, findingsOf, type Report } from "./findings.ts";
import type { ShapesAsk, ShapesFound } from "./shapes.ts";

export type Checked = Report & {
  /** The scene as it was read (`moment`). */
  moment: string;
  seconds: number;
};

/** How far the check a person waits for is, null when none is. */
export const checking = shallowRef<{ share: number; doing: string } | null>(null);
export const report = shallowRef<Checked | null>(null);
/** Why the last check gave no answer. */
export const problem = ref("");
/** The scene as it stands: another after an edit, and, where it has keys, at another time. */
export const moment = computed(() => {
  const version = editVersion.value;
  return Object.keys(model.doc.animation?.tracks ?? {}).length ? `${version} at ${currentTime.value}` : `${version}`;
});
export const stale = computed(() => !!report.value && report.value.moment !== moment.value);
/** Findings passed over until another scene opens, by key. */
export const ignored = shallowRef<ReadonlySet<string>>(new Set());
/** The scene as the check, or a fix made since, left it: any other edit may have mended a thing already, or moved it. */
const known = ref("");
const fixable = computed(() => known.value === moment.value);

interface Run {
  stop(): void;
  /** Whether a person waits for it, and not only an agent. */
  person: boolean;
  at: { share: number; doing: string };
  done: Promise<Checked | null>;
}
let running: Run | null = null;

/**
 * Checks the scene: the answer, or null when it was stopped. One under way is joined, not started again. Asked by an agent
 * (`person` false), the panel keeps what a person has there: their list, their marks and what they mended.
 */
export function checkScene(person = true): Promise<Checked | null> {
  if (person && !running?.person) {
    problem.value = "";
    show(null);
    checking.value = running?.at ?? { share: 0, doing: "Waiting for the scene to finish opening" };
  }
  if (running) {
    running.person ||= person;
    return running.done;
  }
  let stopped = false, end: () => void = () => {}, leave: () => void = () => {};
  const left = new Promise<void>((resolve) => (leave = resolve));
  const mine: Run = {
    person,
    at: { share: 0, doing: "Waiting for the scene to finish opening" },
    done: Promise.resolve(null),
    // At once, whatever it waits for: the next check starts afresh.
    stop() {
      stopped = true;
      end();
      leave();
      over();
    },
  };
  const over = () => {
    if (running !== mine) return;
    running = null;
    checking.value = null;
  };
  const say = (share: number, doing: string) => {
    mine.at = { share, doing };
    if (!stopped && mine.person) checking.value = mine.at;
  };
  const run = async (): Promise<Checked | null> => {
    const started = performance.now();
    try {
      const settled = wholeScene(60_000, "it wasn't checked").then(() => materialsSettled(20_000));
      await Promise.race([settled, left]);
      if (stopped) return null;
      const read = moment.value;
      say(0, "Reading the scene");
      const snapshot = await collect(() => stopped, (share) => say(0.15 * share, "Reading the scene"));
      const found = stopped ? null : await new Promise<ShapesFound | null>((resolve, reject) => {
        const worker = new Worker(new URL("./check.worker.ts", import.meta.url), { type: "module" });
        const quit = () => (worker.terminate(), (end = () => {}));
        end = () => (quit(), resolve(null));
        worker.onerror = (e) => (quit(), reject(new Error(e.message || "The check couldn't start.")));
        worker.onmessage = ({ data }: MessageEvent<{ found?: ShapesFound; error?: string; share?: number; doing?: string }>) => {
          if (data.found) quit(), resolve(data.found);
          else if (data.error) quit(), reject(new Error(data.error));
          else say(0.15 + 0.85 * data.share!, data.doing!);
        };
        worker.postMessage(snapshot.shapes, buffersOf(snapshot.shapes));
      });
      if (!found || stopped) return null;
      const answer: Checked = { ...findingsOf(snapshot, found), moment: read, seconds: (performance.now() - started) / 1000 };
      if (mine.person) {
        report.value = answer;
        known.value = read;
        made.value = [];
      }
      return answer;
    } catch (error) {
      if (stopped) return null;
      if (mine.person) problem.value = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      over();
    }
  };
  running = mine;
  return (mine.done = run());
}

/** Ends the check under way; the answer before it stays. */
export const stopCheck = (): void => running?.stop();

function buffersOf(ask: ShapesAsk): Transferable[] {
  return [...ask.geometries.flatMap((g) => [g.positions.buffer, ...(g.index ? [g.index.buffer] : []), ...(g.normals ? [g.normals.buffer] : [])]), ...ask.objects.flatMap((o) => o.parts.map((p) => p.matrices.buffer))];
}

export function ignore(finding: Finding, on = true): void {
  const next = new Set(ignored.value);
  if (on) next.add(finding.key);
  else next.delete(finding.key);
  ignored.value = next;
}
export const ignoreNone = (): void => void (ignored.value = new Set());

/** What the buttons did since the check: to what, and whether it still stands, which an undo ends. */
const made = shallowRef<{ to: string; stands: () => boolean }[]>([]);
/** What a finding's button changes. One modifier mends every line about an object, and two would undo each other. */
const changes = (finding: Finding) => (finding.fix === "delete" ? finding.key : `${finding.fix}:${model.doc.nodes[finding.objects[0]!]?.object}`);
/** The findings their buttons have mended, by key. */
export const mended = computed<ReadonlySet<string>>(() => {
  void editVersion.value;
  const done = new Set(made.value.filter((m) => m.stands()).map((m) => m.to));
  return new Set(done.size ? report.value?.findings.filter((f) => f.fix && done.has(changes(f))).map((f) => f.key) : []);
});

/** Mends what one button safely can, as one undo step. */
export function fix(finding: Finding): void {
  if (!finding.fix || !canFix(finding)) return;
  const to = changes(finding);
  if (finding.fix === "delete") {
    const id = finding.objects.at(-1)!;
    deleteNodes([id]);
    made.value = [...made.value, { to, stands: () => !model.doc.nodes[id] }];
  } else {
    const object = model.doc.objects[model.doc.nodes[finding.objects[0]!]!.object!]!;
    const id = newId(), [type, params, label] = finding.fix === "flip" ? (["normal", { flip: true }, "Turn Faces Round"] as const) : (["capholes", {}, "Close Holes"] as const);
    model.transact(label, () => {
      model.set(`modifier:${id}`, { id, type, params, enabled: true });
      model.set(`object:${object.id}/modifiers`, [...object.modifiers, id]);
    });
    made.value = [...made.value, { to, stands: () => !!model.doc.objects[object.id]?.modifiers.includes(id) }];
  }
  known.value = moment.value;
  mark(null);
}

/** Whether a finding's button would do only what it says: its objects as they were checked, and nothing else hanging on them. */
export function canFix(finding: Finding): boolean {
  if (!finding.fix || !fixable.value || mended.value.has(finding.key)) return false;
  const nodes = finding.objects.map((id) => model.doc.nodes[id]);
  if (nodes.some((n) => !n?.object)) return false;
  if (finding.fix === "delete") {
    const id = finding.objects.at(-1)!;
    return subtree(model.doc, id).length === 1 && !nodes.at(-1)!.group && !mentioned(id);
  }
  // Each object of one shape is told by one line, and one modifier mends them only where they share the record too.
  const object = nodes[0]!.object!;
  if (nodes.some((n) => n!.object !== object)) return false;
  // What is made from it (a Reference, a Boolean, a graph) would change as well, or be mended twice.
  const { [object]: own, ...others } = model.doc.objects;
  if (own?.base.kind === "reference" || [object, ...finding.objects].some((id) => names([others, model.doc.modifiers], id))) return false;
  // On a sub-object selection coming up the stack, a modifier works on that alone.
  const top = rowsOf(finding.objects[0]!)?.[0];
  return !!top && !selectionAt(finding.objects[0]!, top);
}

/** Whether anything else in the scene names an object: a Boolean's operand, a guide, its keys, a published input. */
function mentioned(id: string): boolean {
  const { nodes, ...rest } = model.doc;
  return names([Object.fromEntries(Object.entries(nodes).filter(([key]) => key !== id)), rest], id);
}
/** Whether records name something, by its id or by a path into it. A mesh's numbers are passed over: they name nothing, and are most of a scene. */
function names(records: unknown, id: string): boolean {
  const text = JSON.stringify(records, (_, v) => (Array.isArray(v) && typeof v[0] === "number" ? undefined : v)), bare = JSON.stringify(id).slice(1, -1);
  return [`"${bare}"`, `:${bare}/`, `:${bare}"`].some((as) => text.includes(as));
}

/** The finding shown in the views, by key. */
export const shown = ref("");

/** Selects a finding's objects, frames them, or the place on them, and marks it; null shows none. */
export function show(finding: Finding | null): void {
  shown.value = finding?.key ?? "";
  // Once the scene has changed the place may be empty air: the object is shown whole then.
  const where = fixable.value ? finding?.where : undefined;
  mark(where ?? null);
  if (!finding) return;
  const ids = finding.objects.filter((id) => model.doc.nodes[id]);
  if (!ids.length) return;
  selection.set(ids);
  const whole = boxOf(ids);
  // One that shows nothing has only its place.
  if (whole.isEmpty()) for (const id of ids) whole.expandByPoint(sceneView.groupOf(id)?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3()).expandByScalar(0.5 / metresPerUnit(model.doc));
  if (!where) return void viewports.value?.zoomExtents(whole);
  // Near enough to see it, and far enough to see what it is on: of two things, for the smaller.
  const { at, edges = [], triangles = [] } = where;
  const box = new THREE.Box3().setFromArray([...at, ...edges, ...triangles]);
  const least = Math.min(...ids.map((id) => boxOf([id]).getSize(new THREE.Vector3()).length()).filter((s) => s > 0));
  const size = box.getSize(new THREE.Vector3()).length();
  if (Number.isFinite(least) && size < 0.4 * least) box.expandByScalar((0.4 * least - size) / 3.5);
  viewports.value?.zoomExtents(box);
}

/** What the views draw for objects, as a box in the world: a placed scene's meshes too, which partsOf leaves out. */
function boxOf(ids: string[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const id of ids) for (const part of sceneView.drawnFor(id)) box.expandByObject(part);
  return box;
}

const MARK = 0xef5b4c;
const marks = new THREE.Group();
marks.name = "check";

/** Draws a place, edges or faces over everything, so that one behind a wall is seen too. */
function mark(where: Finding["where"] | null): void {
  for (const o of [...marks.children] as THREE.Mesh[]) {
    marks.remove(o);
    if (!(o as unknown as THREE.Sprite).isSprite) o.geometry.dispose();
    (o.material as THREE.Material).dispose();
  }
  if (marks.parent || where) viewports.value?.requestRender();
  if (!where) return void marks.removeFromParent();
  const lines = (at: number[]) => new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  const drawn: THREE.Object3D[] = [];
  const over = { color: MARK, transparent: true, depthTest: false, depthWrite: false };
  if (where.triangles?.length) {
    const t = where.triangles, sides: number[] = [];
    for (let k = 0; k < t.length; k += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]] as const) sides.push(t[k + a]!, t[k + a + 1]!, t[k + a + 2]!, t[k + b]!, t[k + b + 1]!, t[k + b + 2]!);
    drawn.push(new THREE.Mesh(lines(t), new THREE.MeshBasicMaterial({ ...over, opacity: 0.35, side: THREE.DoubleSide })), new THREE.LineSegments(lines(sides), new THREE.LineBasicMaterial({ ...over, opacity: 0.8 })));
  }
  if (where.edges?.length) drawn.push(new THREE.LineSegments(lines(where.edges), new THREE.LineBasicMaterial(over)));
  // A line is a pixel wide: dots along an opening's edge make a small one plain.
  const dots = where.edges?.length ? Array.from({ length: Math.min(60, where.edges.length / 6) }, (_, k, n = where.edges!.length / 6) => new THREE.Vector3().fromArray(where.edges!, 6 * Math.floor((k * n) / Math.min(60, n)))) : where.triangles?.length ? [] : [new THREE.Vector3(...where.at)];
  if (dots.length) drawn.push(makeDots(dots, dots.flatMap(() => new THREE.Color(MARK).toArray()), where.edges?.length ? 5 : 11, LAYER.overlay, false));
  for (const [k, o] of drawn.entries()) {
    o.layers.set(LAYER.overlay);
    o.renderOrder = 395 + k;
    o.frustumCulled = false;
    o.raycast = () => {};
    marks.add(o);
  }
  world.add(marks);
}

// An edit, or another time, may move what is marked away from its mark.
watch(moment, () => mark(null), { flush: "sync" });
// Another scene: what was said of the one before says nothing of it.
model.onChange((_, cause) => {
  if (cause !== "load") return;
  stopCheck();
  report.value = null;
  problem.value = "";
  ignored.value = new Set();
  made.value = [];
  show(null);
});
