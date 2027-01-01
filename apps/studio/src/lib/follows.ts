// What stands on a point (scene's follows.ts) goes where the point goes. An edit brings it along in its own undo step, whatever it
// was that moved the point: the node itself, one above it, a control or an object of the placed scene the point is in. What comes
// another way (the time's values, someone else's edit, a placed scene read again) is followed as it is drawn, neither undone nor
// sent, since each studio works out the same place. One moved by hand keeps its new distance from its point.
import { cableParams, cablesOf, type Change, followers, followRefusal, followSays, followWrites, goesWith, type Id, INSIDE, isShown, offsetNow, type Path, pointMatrix, pointName, reachable, type SceneNode, standWrites, subtree } from "@3js-studio/scene";
import { ref, watch } from "vue";

import { placedScenes, placedVersion } from "./generatorTypes.ts";
import { sayInside } from "./inside.ts";
import { model, selected } from "./studio.ts";

type Write = { path: Path; value: never };
const sceneOf = (file: string) => placedScenes.docOf(file);

/** The nodes that follow, found again only when a node's record may have changed: every write asks. */
let known: ReadonlySet<Id> | null = null;
const following = () => (known ??= new Set(followers(model.doc).map((n) => n.id)));

/** Whether a selected node goes where another selected one goes, by a point it stands on or carries. */
export const goesWithSelected = (id: Id): boolean => following().size > 0 && goesWith(model.doc, id, new Set(selected.value)) && carriedByPoint(id);
/** Whether a point is in the way from a node up to what carries it, rather than parents alone. */
function carriedByPoint(id: Id): boolean {
  for (let n: SceneNode | undefined = model.doc.nodes[id]; n; n = n.parent ? model.doc.nodes[n.parent] : undefined) if (n.follows) return n.id === id;
  return false;
}

/** What a path's change may have moved: a node, or what a placed scene has inside it. */
const MOVES = /^(node:[^/]+(\/(transform|parent|follows|objectOffset)(\/.*)?)?|object:[^/]+(\/base(\/(file|values|changes)(\/.*)?)?)?)$/;

function brought(change: Change): Write[] {
  if (/^node:[^/]+(\/follows(\/.*)?)?$/.test(change.path)) known = null;
  if (!following().size || !MOVES.test(change.path)) return [];
  const { doc } = model;
  const out: Write[] = [];
  const own = /^node:([^/]+)\/transform(\/|$)/.exec(change.path)?.[1];
  const node = own ? doc.nodes[own] : undefined;
  if (node?.follows) {
    // Moved by itself: it stands so far off its point from now on.
    const { point } = node.follows;
    if (typeof pointMatrix(doc, sceneOf, point) !== "string") {
      const offset = offsetNow(doc, sceneOf, node.id, point);
      const follows = offset ? { point, offset } : { point };
      if (JSON.stringify(follows) !== JSON.stringify(node.follows)) out.push({ path: `node:${node.id}/follows`, value: follows as never });
    }
    // What stands on it comes with it; itself, it is where it was put.
    return [...out, ...(followWrites(doc, sceneOf, (n) => n.id !== node.id) as Write[])];
  }
  return followWrites(doc, sceneOf) as Write[];
}

/** What comes along by a point as these move: what stands on one, with what is linked under it, and the cables that end at one. Snapped to, it would pull the drag after itself. */
export function broughtWith(ids: readonly string[]): Id[] {
  const { doc } = model;
  const over = new Set(ids.map((id) => id.split(INSIDE, 1)[0]!));
  const goes = (id: Id) => over.has(id) || goesWith(doc, id, over);
  const stands = [...following()].filter((id) => goes(id)).flatMap((id) => subtree(doc, id).map((n) => n.id));
  const ends = (p: unknown) => typeof p === "string" && !!p && goes(p.split(INSIDE, 1)[0]!);
  return [...stands, ...cablesOf(doc).flatMap((n) => (ends(cableParams(doc, n.id).from) || ends(cableParams(doc, n.id).to) ? [n.id] : []))];
}

/** Bumped when what the panel says of a point may have changed with no edit: a placed scene read again. */
export const pointsVersion = ref(0);
/** Those whose point had gone when last looked, so that each is said once. */
let gone = new Set<Id>();
function sayGone(say: boolean): void {
  const now = new Set([...following()].filter((id) => pointMatrix(model.doc, sceneOf, model.doc.nodes[id]!.follows!.point) === "gone"));
  const lost = [...now].filter((id) => !gone.has(id));
  gone = now;
  if (say && lost.length) sayInside(`${followSays(model.doc, sceneOf, lost[0]!)!.says}${lost.length > 1 ? `, and so do ${lost.length - 1} more` : ""}.`);
}

export function registerFollows(): void {
  model.companions.push(brought);
  let bringing = false;
  const bring = () => {
    if (bringing || !following().size) return;
    const writes = followWrites(model.doc, sceneOf);
    if (!writes.length) return;
    bringing = true;
    try {
      model.applyAnimated(writes);
    } finally {
      bringing = false;
    }
  };
  model.onChange((changes, cause) => {
    if (cause !== "edit" && cause !== "animate") known = null;
    if (bringing) return;
    if (cause === "load" || changes.some((c) => MOVES.test(c.path))) {
      // An edit has brought them, and an undo has put them back.
      if (cause !== "edit") bring();
      if (cause !== "animate" && (following().size || gone.size)) sayGone(cause !== "load");
    }
  });
  watch(placedVersion, () => {
    bring();
    if (following().size) sayGone(true);
    pointsVersion.value++;
  }, { flush: "post" });
}

// ── What a panel offers ──

/** A point a node can stand on or a cable leave from. */
export interface PointChoice {
  point: string;
  name: string;
  /** What kind of thing it is of, to list the likely ones first. */
  of: "point" | "socket" | "object";
}
/** The points of the open scene and those its placed scenes hand out, the likely ones first: Point helpers, what is named as a socket, then any object. `but`: those a node can't stand on are left out. */
export function pointChoices(but?: Id): PointChoice[] {
  const { doc } = model;
  const out: PointChoice[] = [];
  for (const node of Object.values(doc.nodes)) {
    if (node.note || node.id === but || (but && followRefusal(doc, but, node.id))) continue;
    const base = node.object ? doc.objects[node.object]?.base : undefined;
    const point = !base || (base.kind === "helper" && base.type === "point");
    if (point || isShown(doc, node)) out.push({ point: node.id, name: node.name, of: point ? "point" : "object" });
    const inner = base?.kind === "scene" ? sceneOf(base.file) : null;
    for (const r of inner ? reachable(inner, sceneOf) : []) {
      const object = r.node.object ? r.doc.objects[r.node.object]?.base : undefined;
      const bare = !object || object.kind === "helper";
      const id = `${node.id}${INSIDE}${r.key}`;
      out.push({ point: id, name: pointName(doc, sceneOf, id), of: bare ? "socket" : "object" });
    }
  }
  const order = { socket: 0, point: 1, object: 2 };
  return out.sort((a, b) => order[a.of] - order[b.of] || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** A point as a field says it: its name, and whether it has gone. */
export const pointSays = (point: string): { name: string; gone: boolean } => {
  const gone = pointMatrix(model.doc, sceneOf, point) === "gone";
  return { name: gone ? "A point that has gone" : pointName(model.doc, sceneOf, point), gone };
};

/** Stands a node on a point, or on none: one undo step. Answers why it can't, or null. */
export function standOn(id: Id, point: string | null, keep = false): string | null {
  try {
    const writes = standWrites(model.doc, sceneOf, id, point, { keep });
    model.transact(point === null ? "Stand On Nothing" : "Stand On", () => writes.forEach((w) => model.set(w.path, w.value as never)));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
