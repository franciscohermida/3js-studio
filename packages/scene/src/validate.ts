// Whether a document is whole: every record of the right shape, every reference pointing at a
// record that exists, no node linked under itself and no Reference made from itself. A scene room
// checks the document after each batch of writes from a client and takes the batch back when this
// finds a problem, so a client can't leave a room in a state that breaks everyone's studio.
import { BUILT_IN_RECIPES, recipeProblem } from "./bake.ts";
import { wiredId } from "./document.ts";
import { isKeyable, isKeyableValue, trackId } from "./animation.ts";

/** A custom key's slope: left out, a number, or one per component of a place. */
const slopeOk = (v: unknown) => v === undefined || Number.isFinite(v) || (Array.isArray(v) && v.length <= 4 && v.every(Number.isFinite));
import { objectSpec } from "./lights.ts";
import { nodeNoteProblem, noteProblem } from "./notes.ts";
import { lookProblem } from "./look.ts";
import { changesAreWhole, exposedProblem } from "./exposed.ts";
import { interfaceProblem } from "./interface.ts";
import { cableProblem, isCable } from "./cables.ts";
import { followLoop, followsProblem } from "./follows.ts";
import { handleProblem } from "./handles.ts";
import { jointProblem } from "./joints.ts";
import { surfacesProblem } from "./surfaces.ts";

/** Frames a scene may name, and the longest segment or range: 100,000 frames is over an hour at 24. */
const MAX_FRAME = 10_000_000;
const MAX_SPAN = 100_000;
import { DISPLAY_DEFAULTS, METRES_PER, RENDER_DEFAULTS, type SceneDocument, type Transform, VRAY_DEFAULTS } from "./document.ts";

const isNumberTuple = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
const isTransform = (t: unknown): t is Transform =>
  typeof t === "object" && t !== null && isNumberTuple((t as Transform).position, 3) && isNumberTuple((t as Transform).rotation, 4) && isNumberTuple((t as Transform).scale, 3);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * What is only too long or too many in a whole document, each thing said once, with how much it is: a room refuses it, as every studio there would build
 * it. A count (segments, sides, steps) may be five times the panel's most, for files that hold more than it lets you type, and words
 * (a Text's) a sign's worth, not a book.
 */
export function limitProblems(doc: SceneDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, m] of Object.entries(doc.modifiers)) if ((m.name?.length ?? 0) > 200) out.set(`modifier ${id}'s name is too long`, m.name!.length);
  for (const [what, list, most] of [["clips", doc.animation?.clips, 200], ["time tags", doc.animation?.tags, 1000]] as const) {
    if (!list) continue;
    if (list.length > most) out.set(`the animation has more than ${most} ${what}`, list.length);
    for (const { name } of list) if (name.length > 100) out.set(`the name "${name.slice(0, 40)}…" of the animation's ${what} is too long`, name.length);
  }
  for (const [id, { base }] of Object.entries(doc.objects)) {
    if (base.kind === "primitive" || base.kind === "shape")
      for (const p of objectSpec(base.type)?.parameters ?? []) {
        const v = (base.params as Record<string, unknown>)[p.name];
        if ((p.kind === "text" || p.kind === "file") && typeof v === "string" && v.length > 2000) out.set(`object ${id}'s ${p.label} is too long`, v.length);
        if (p.kind === "integer" && typeof v === "number" && v > (p.max ?? 200) * 5) out.set(`object ${id}'s ${p.label} is too many`, v);
      }
    if (base.kind !== "graph") continue;
    const graph = `object ${id}'s graph`;
    const { nodes, settings = {} } = base.graph;
    if (Object.keys(nodes).length > 2000) out.set(`${graph} has more than 2000 nodes`, Object.keys(nodes).length);
    if (Object.keys(settings).length > 200) out.set(`${graph} has more than 200 settings`, Object.keys(settings).length);
    for (const [node, n] of Object.entries(nodes)) {
      if (n.inputs.length > 64) out.set(`${graph}'s node ${node} has too many inputs`, n.inputs.length);
      if ((n.name?.length ?? 0) > 200) out.set(`${graph}'s node ${node} has too long a name`, n.name!.length);
    }
    for (const [name, s] of Object.entries(settings)) if ((s.label?.length ?? 0) > 200) out.set(`${graph}'s setting ${name} has too long a label`, s.label!.length);
  }
  return out;
}

/**
 * What an edit made wrong: a document that isn't whole, or something past the limits that wasn't before it, or further past (`before`, the document's
 * limitProblems then). A scene already past one, made by its person, can still be edited everywhere else; a room's never is.
 */
export function editProblem(doc: SceneDocument, before: ReadonlyMap<string, number>): string | null {
  return documentProblem(doc, { limits: false }) ?? [...limitProblems(doc)].find(([p, much]) => much > (before.get(p) ?? 0))?.[0] ?? null;
}

/** A primitive's or a shape's settings, each of its own kind. */
function textProblem(type: string, params: Record<string, unknown>): string | null {
  for (const p of objectSpec(type)?.parameters ?? []) {
    const v = params[p.name];
    if ((p.kind === "text" || p.kind === "file") && v !== undefined && typeof v !== "string") return `${p.label} isn't text`;
    if (p.kind === "integer" && v !== undefined && !Number.isFinite(v)) return `${p.label} isn't a number`;
  }
  return null;
}

/**
 * The first problem found, or null when the document is whole. `limits` (on by default) also refuses what is only too long or too many
 * (limitProblems), which protects everyone in a room from what one client sends. A person's own file is read without them: the studio let them make it, so
 * refusing to open it again would lose their scene (a Text past 2,000 characters did).
 */
export function documentProblem(doc: SceneDocument, { limits = true }: { limits?: boolean } = {}): string | null {
  return wholeProblem(doc) ?? (limits ? ([...limitProblems(doc).keys()][0] ?? null) : null);
}

function wholeProblem(doc: SceneDocument): string | null {
  if (!isRecord(doc) || doc.format !== "3js-studio.scene" || doc.v !== 1) return "not a scene document";
  for (const table of ["nodes", "objects", "modifiers", "layers"] as const) if (!isRecord(doc[table])) return `${table} is not a table`;
  if (!has(doc.layers, doc.currentLayer)) return "the current layer doesn't exist";

  for (const [id, layer] of Object.entries(doc.layers)) {
    if (!isRecord(layer) || layer.id !== id || typeof layer.name !== "string") return `layer ${id} is malformed`;
    if (layer.parent !== null && !has(doc.layers, layer.parent)) return `layer ${id}'s parent doesn't exist`;
  }
  for (const [id, m] of Object.entries(doc.modifiers)) {
    if (!isRecord(m) || m.id !== id || typeof m.type !== "string" || !isRecord(m.params) || typeof m.enabled !== "boolean" || (m.name !== undefined && typeof m.name !== "string")) return `modifier ${id} is malformed`;
  }
  for (const table of ["materials", "maps"] as const) {
    const records = doc[table];
    if (records === undefined) continue;
    if (!isRecord(records)) return `${table} is not a table`;
    for (const [id, r] of Object.entries(records)) {
      if (!isRecord(r) || r.id !== id || typeof r.name !== "string" || typeof r.type !== "string" || !isRecord(r.params) || !isRecord(r.maps)) return `${table} ${id} is malformed`;
      const from = slotsTake(table, r.type);
      if (Object.values(r.maps).some((m) => !slotHolds(doc, from, m))) return `${table} ${id} names a missing map`;
    }
  }
  if (doc.viewExposure !== undefined && !(Number.isFinite(doc.viewExposure) && Math.abs(doc.viewExposure) <= 20)) return "the views' exposure is malformed";
  if (doc.notes !== undefined) {
    if (!doc.notes || typeof doc.notes !== "object" || Array.isArray(doc.notes)) return "the notes are malformed";
    for (const [id, note] of Object.entries(doc.notes)) {
      const wrong = noteProblem(note);
      if (wrong) return wrong;
      if (note.id !== id) return `note ${id}'s id doesn't match its key`;
    }
  }
  if (doc.renderSettings !== undefined) {
    if (!isRecord(doc.renderSettings)) return "the render settings are malformed";
    const r = doc.renderSettings;
    // Each within what Render Setup offers, so a document can't ask for a canvas or a sequence nobody could render.
    const within: Record<string, [number, number]> = { width: [16, 8192], height: [16, 8192], passes: [1, 65536], maxDepth: [1, 64], rangeStart: [-MAX_FRAME, MAX_FRAME], rangeEnd: [-MAX_FRAME, MAX_FRAME], every: [1, MAX_SPAN] };
    for (const [name, [low, high]] of Object.entries(within)) {
      const v = r[name];
      if (v !== undefined && !(Number.isFinite(v) && (v as number) >= low && (v as number) <= high)) return `the render setting ${name} is malformed`;
    }
    if (Math.abs(Number(r.rangeEnd ?? 0) - Number(r.rangeStart ?? 0)) > MAX_SPAN) return "the render range is too long";
    if (r.time !== undefined && !["single", "segment", "range"].includes(r.time)) return "the render setting time is malformed";
    // A camera since deleted renders the active view: only its kind is checked.
    if (r.camera !== undefined && typeof r.camera !== "string") return "the render setting camera is malformed";
    for (const name of ["reflectCaustics", "refractCaustics"]) if (r[name] !== undefined && typeof r[name] !== "boolean") return `the render setting ${name} is malformed`;
  }
  if (doc.look !== undefined) {
    const wrong = lookProblem(doc.look);
    if (wrong) return wrong;
  }
  // A grid deleted since leaves the home grid in use, not a broken scene.
  if (doc.activeGrid !== undefined && typeof doc.activeGrid !== "string") return "the active grid is malformed";
  if (doc.bakeRecipes !== undefined) {
    if (!Array.isArray(doc.bakeRecipes)) return "the bake recipes are malformed";
    const ids = new Set<string>();
    for (const r of doc.bakeRecipes) {
      const p = recipeProblem(r);
      if (p) return `a bake recipe is malformed: ${p}`;
      const id = (r as { id: string }).id;
      if (ids.has(id) || BUILT_IN_RECIPES.some((b) => b.id === id)) return `bake recipe ${id} is there twice, or is a built-in one's id`;
      ids.add(id);
    }
  }
  if (doc.asset !== undefined) {
    if (!isRecord(doc.asset) || !Array.isArray(doc.asset.exposed)) return "the asset settings are malformed";
    // A key may stand more than once: one setting written to several places (a variant seeding the builder and its dent).
    const seen = new Set<string>();
    for (const e of doc.asset.exposed) {
      if (!isRecord(e) || typeof e.key !== "string" || !e.key || typeof e.path !== "string" || (e.label !== undefined && typeof e.label !== "string")) return "an exposed setting of the asset is malformed";
      if (seen.has(`${e.key}\n${e.path}`)) return `the asset exposes ${e.key} at ${e.path} twice`;
      seen.add(`${e.key}\n${e.path}`);
    }
    if (doc.asset.interface !== undefined) {
      const wrong = interfaceProblem(doc.asset.interface);
      if (wrong) return wrong;
      const twice = doc.asset.interface.inputs.find((i) => doc.asset!.exposed.some((e) => e.key === i.key));
      if (twice) return `the asset publishes ${twice.key} both as an input and as an exposed setting`;
    }
    if (doc.asset.objects !== undefined) {
      const wrong = exposedProblem(doc.asset.objects);
      if (wrong) return wrong;
    }
  }
  if (doc.extensions !== undefined && !isRecord(doc.extensions)) return "the scene's extensions are malformed";
  if (doc.placesFrom !== undefined && !(typeof doc.placesFrom === "string" && doc.placesFrom.length > 0 && doc.placesFrom.length <= 200)) return "the folder its placed scenes come from is malformed";
  if (doc.units !== undefined && !Object.hasOwn(METRES_PER, doc.units)) return "the scene's units are malformed";
  if (doc.packs !== undefined && (!Array.isArray(doc.packs) || !doc.packs.every((p) => typeof p === "string" && /^[0-9a-f]{64}$/.test(p)))) return "the scene's packs are malformed";
  if (doc.animation !== undefined) {
    const a = doc.animation;
    if (!isRecord(a) || !Number.isFinite(a.start) || !Number.isFinite(a.end) || !(a.end > a.start) || Math.abs(a.start) > MAX_FRAME || Math.abs(a.end) > MAX_FRAME || a.end - a.start > MAX_SPAN || !Number.isFinite(a.fps) || !(a.fps > 0) || a.fps > 1000 || !isRecord(a.tracks)) return "the animation is malformed";
    for (const [id, track] of Object.entries(a.tracks)) {
      // A track writes where it names at every time change, past the room's check of writes: only what can be keyed.
      if (!isRecord(track) || typeof track.path !== "string" || !isKeyable(track.path) || id !== trackId(track.path) || !Array.isArray(track.keys) || (track.outOfRange !== undefined && track.outOfRange !== "cycle" && track.outOfRange !== "pingPong")) return `animation track ${id} is malformed`;
      if (track.keys.some((k) => !isRecord(k) || !Number.isFinite(k.t) || Math.abs(k.t as number) > MAX_FRAME || !isKeyableValue(track.path, k.v) || (k.kind !== undefined && !["smooth", "linear", "step", "custom"].includes(k.kind as string)) || !slopeOk(k.in) || !slopeOk(k.out))) return `animation track ${id} has a malformed key`;
      // Sampling takes keys in time order; two at one time would divide a tangent by zero.
      if (track.keys.some((k, i) => i > 0 && !((k as { t: number }).t > (track.keys[i - 1] as { t: number }).t))) return `animation track ${id} has keys out of time order`;
    }
    const named = (n: unknown) => typeof n === "string" && n.length > 0;
    if (a.clips !== undefined && (!Array.isArray(a.clips) || !a.clips.every((c) => isRecord(c) && named(c.name) && Number.isFinite(c.start) && Number.isFinite(c.end) && (c.end as number) > (c.start as number) && Math.abs(c.start as number) <= MAX_FRAME && Math.abs(c.end as number) <= MAX_FRAME && (c.loop === undefined || typeof c.loop === "boolean")))) return "the animation's clips are malformed";
    if (a.clips && new Set((a.clips as { name: string }[]).map((c) => c.name)).size !== a.clips.length) return "two of the animation's clips share a name";
    if (a.tags !== undefined && (!Array.isArray(a.tags) || !a.tags.every((g) => isRecord(g) && named(g.name) && Number.isFinite(g.t) && Math.abs(g.t as number) <= MAX_FRAME))) return "the animation's time tags are malformed";
  }
  const fed = slotLoop(doc, "maps");
  if (fed) return `map ${fed} feeds itself through its wires`;
  const held = slotLoop(doc, "materials");
  if (held) return `material ${held} holds itself through its slots`;
  for (const [id, o] of Object.entries(doc.objects)) {
    if (!isRecord(o) || o.id !== id || !isRecord(o.base) || !Array.isArray(o.modifiers)) return `object ${id} is malformed`;
    if (o.modifiers.some((m) => typeof m !== "string" || !has(doc.modifiers, m))) return `object ${id} names a missing modifier`;
    if (o.selectionSets !== undefined && (!Array.isArray(o.selectionSets) || o.selectionSets.some((s) => !isRecord(s) || typeof s.name !== "string" || typeof s.level !== "string" || !Array.isArray(s.indices) || s.indices.some((k) => !Number.isInteger(k) || k < 0)))) return `object ${id}'s selection sets are malformed`;
    if (o.contexts !== undefined && (!isRecord(o.contexts) || Object.values(o.contexts).some((c) => !isRecord(c) || !Array.isArray(c.frame)))) return `object ${id}'s modifier contexts are malformed`;
    const base = o.base;
    if (base.kind === "primitive") {
      if (typeof base.type !== "string" || !isRecord(base.params)) return `object ${id}'s primitive is malformed`;
      const wrong = textProblem(base.type, base.params);
      if (wrong) return `object ${id}'s ${wrong}`;
    } else if (base.kind === "import") {
      if (typeof base.source !== "string" || typeof base.index !== "number") return `object ${id}'s import is malformed`;
    } else if (base.kind === "reference") {
      if (!has(doc.objects, base.object)) return `object ${id} references a missing object`;
    } else if (base.kind === "light" || base.kind === "camera" || base.kind === "helper") {
      if (typeof base.type !== "string" || !isRecord(base.params)) return `object ${id}'s ${base.kind} is malformed`;
      if (o.modifiers.length) return `object ${id} is a ${base.kind} with modifiers`;
    } else if (base.kind === "generator") {
      // A guide deleted leaves its key naming nothing: the generator keeps its last settings and cooks without it.
      if (typeof base.type !== "string" || !isRecord(base.params) || !Number.isFinite(base.seed) || !isRecord(base.guides) || Object.values(base.guides).some((g) => typeof g !== "string")) return `object ${id}'s generator is malformed`;
    } else if (base.kind === "output") {
      if (typeof base.key !== "string" || !base.key) return `object ${id}'s output is malformed`;
    } else if (base.kind === "scene") {
      if (typeof base.file !== "string" || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.scene\.json$/.test(base.file) || (base.values !== undefined && !isRecord(base.values)) || (base.changes !== undefined && !changesAreWhole(base.changes))) return `object ${id}'s placed scene is malformed`;
    } else if (base.kind === "shape") {
      if (typeof base.type !== "string" || !isRecord(base.params)) return `object ${id}'s shape is malformed`;
      const wrong = textProblem(base.type, base.params) ?? (isCable(base) ? cableProblem(base.params) : null);
      if (wrong) return `object ${id}'s ${wrong}`;
    } else if (base.kind === "spline") {
      if (!isRecord(base.shape) || !Array.isArray(base.shape.splines)) return `object ${id}'s spline is malformed`;
      if (base.shape.splines.some((s) => !splineIsWhole(s))) return `object ${id} has a malformed spline`;
    } else if (base.kind === "poly") {
      const problem = polyProblem(base.mesh);
      if (problem) return `object ${id}'s mesh ${problem}`;
    } else if (base.kind === "graph") {
      const problem = graphProblem(base.graph);
      if (problem) return `object ${id}'s graph ${problem}`;
    } else return `object ${id} has an unknown base`;
  }
  // References may not loop.
  for (const id of Object.keys(doc.objects)) {
    const seen = new Set<string>();
    for (let o = doc.objects[id]; o?.base.kind === "reference"; o = doc.objects[o.base.object]) {
      if (seen.has(o.id)) return `object ${id}'s references loop`;
      seen.add(o.id);
    }
  }
  for (const [id, n] of Object.entries(doc.nodes)) {
    if (isRecord(n) && n.material != null && (typeof n.material !== "string" || !has(doc.materials, n.material))) return `node ${id} names a missing material`;
    if (!isRecord(n) || n.id !== id || typeof n.name !== "string" || !isTransform(n.transform)) return `node ${id} is malformed`;
    if (n.parent !== null && !has(doc.nodes, n.parent)) return `node ${id}'s parent doesn't exist`;
    if (n.object !== null && !has(doc.objects, n.object)) return `node ${id}'s object doesn't exist`;
    if (!has(doc.layers, n.layer)) return `node ${id}'s layer doesn't exist`;
    if (n.objectOffset !== undefined && !isTransform(n.objectOffset)) return `node ${id}'s object offset is malformed`;
    if (n.joint !== undefined) {
      const wrong = jointProblem(n.joint);
      if (wrong) return `node ${id}'s joint ${wrong}`;
    }
    if (n.handle !== undefined) {
      const wrong = handleProblem(n.handle);
      if (wrong) return `node ${id}'s handle ${wrong}`;
    }
    if (n.follows !== undefined) {
      const wrong = followsProblem(n.follows);
      if (wrong) return `node ${id}'s follows ${wrong}`;
    }
    if (n.group !== undefined && (!isRecord(n.group) || typeof n.group.open !== "boolean")) return `node ${id}'s group is malformed`;
    if (n.piece !== undefined && typeof n.piece !== "boolean") return `node ${id}'s piece flag is malformed`;
    if (n.extensions !== undefined && !isRecord(n.extensions)) return `node ${id}'s extensions are malformed`;
    if (n.note !== undefined) {
      const wrong = nodeNoteProblem(n.note);
      if (wrong) return `node ${id}: ${wrong}`;
    }
    if (n.background !== undefined) {
      const b = n.background as unknown;
      if (!isRecord(b) || typeof b.image !== "string" || (b.opacity !== undefined && typeof b.opacity !== "number") || (b.hidden !== undefined && typeof b.hidden !== "boolean")) return `node ${id}'s background is malformed`;
    }
    if (n.bake !== undefined) {
      const b = n.bake as unknown;
      const count = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
      const key = (v: unknown) => v === undefined || (typeof v === "string" && v.length > 0);
      const finite = (v: unknown) => v === undefined || (typeof v === "number" && Number.isFinite(v));
      if (!isRecord(b) || !count(b.channel, 1, 99) || !key(b.recipe) || !key(b.lightMap) || !key(b.direction) || !key(b.occlusionMap) || !key(b.completeMap)) return `node ${id}'s bake is malformed`;
      // A lightmap says how it was made.
      if (b.lightMap !== undefined && ((b.light !== "bounce" && b.light !== "all") || !count(b.size, 1, 16384) || !count(b.samples, 0, 1e6))) return `node ${id}'s bake is malformed: its lightmap needs light, size and samples`;
      if (b.live !== undefined && !(Array.isArray(b.live) && b.live.every((l) => typeof l === "string"))) return `node ${id}'s bake is malformed: its live lights are a list of nodes`;
      if (!finite(b.intensity) || !finite(b.exposure)) return `node ${id}'s bake is malformed`;
      const v = b.vertexOcclusion;
      if (v !== undefined && !(isRecord(v) && typeof v.asset === "string" && count(v.count, 1, 1e9))) return `node ${id}'s bake has a malformed vertexOcclusion`;
    }
    for (const [key, defaults] of [["render", RENDER_DEFAULTS], ["display", DISPLAY_DEFAULTS], ["vray", VRAY_DEFAULTS]] as const) {
      const flags = n[key];
      if (flags === undefined) continue;
      // Each setting known, of its default's type (numbers finite).
      const known = defaults as unknown as Record<string, unknown>;
      if (!isRecord(flags) || Object.entries(flags).some(([k, v]) => !(k in known) || typeof v !== typeof known[k] || (typeof v === "number" && !Number.isFinite(v)))) return `node ${id}'s ${key} properties are malformed`;
    }
  }
  // Links may not loop.
  for (const id of Object.keys(doc.nodes)) {
    const seen = new Set<string>();
    for (let n = doc.nodes[id]; n?.parent; n = doc.nodes[n.parent]) {
      if (seen.has(n.id)) return `node ${id} is linked under itself`;
      seen.add(n.id);
    }
  }
  const each = followLoop(doc);
  if (each) return `${each[0]} and ${each[1]} follow each other`;
  return null;
}

const point = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
/** What the engine needs of a spline, to read it at all. */
const splineIsWhole = (s: unknown) =>
  isRecord(s) &&
  Array.isArray(s.knots) &&
  s.knots.every((k) => isRecord(k) && ["smooth", "corner", "bezier", "bezierCorner"].includes(k.kind as string) && point(k.point) && (k.in == null || point(k.in)) && (k.out == null || point(k.out)));

/** A graph's shape: nodes with an operator, settings and inputs naming nodes of the same graph, and no loops. */
export function graphProblem(graph: unknown): string | null {
  if (!isRecord(graph) || !isRecord(graph.nodes)) return "is malformed";
  const nodes = graph.nodes as Record<string, unknown>;
  const ids = Object.keys(nodes);
  for (const [id, n] of Object.entries(nodes)) {
    if (!isRecord(n) || typeof n.op !== "string" || !/^[a-z][\w.-]*@\d+$/i.test(n.op) || !isRecord(n.params) || !Array.isArray(n.inputs)) return `node ${id} is malformed`;
    if (n.inputs.some((i) => i !== null && !has(nodes, i))) return `node ${id} takes a missing node`;
    if ((n.bypass !== undefined && typeof n.bypass !== "boolean") || (n.name !== undefined && typeof n.name !== "string")) return `node ${id} is malformed`;
  }
  if (graph.output !== null && !has(nodes, graph.output)) return "outputs a missing node";
  if (graph.ui !== undefined && !isRecord(graph.ui)) return "has a malformed ui";
  if (graph.settings !== undefined) {
    if (!isRecord(graph.settings)) return "has malformed settings";
    for (const [name, s] of Object.entries(graph.settings))
      if (!/^[A-Za-z_]\w{0,63}$/.test(name) || !isRecord(s) || !Number.isFinite(s.value) || (s.label !== undefined && typeof s.label !== "string") || ["min", "max", "step", "order"].some((k) => s[k] !== undefined && !Number.isFinite(s[k])) || (s.color !== undefined && (typeof s.color !== "string" || !/^#[0-9a-f]{6}$/i.test(s.color)))) return `has a malformed setting ${name}`;
  }
  // No node may take its own result, however far round.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const i of (nodes[id] as { inputs: (string | null)[] }).inputs) if (i && visit(i)) return true;
    state.set(id, 2);
    return false;
  };
  for (const id of ids) if (visit(id)) return `loops through node ${id}`;
  return null;
}

/** An id the table holds as its own key, not one it inherits ("constructor", "toString"). */
const has = (table: unknown, id: unknown): boolean => typeof id === "string" && isRecord(table) && Object.hasOwn(table, id);

// What a slot of a material or a map may hold. A script's writes are checked by these too (packages/script), so what it is let
// write is what a file is let hold.

/** The table a record's slots take from: a Multi/Sub-Object's slots hold materials; every other wire comes from a map. */
export const slotsTake = (table: "materials" | "maps", type: string): "materials" | "maps" => (table === "materials" && type === "multi" ? "materials" : "maps");

/** Whether a wire names a record there is, in the table its slot takes from. */
export const slotHolds = (doc: SceneDocument, from: "materials" | "maps", wire: unknown): wire is string => typeof wire === "string" && has(doc[from], wiredId(wire).id);

/** The first map that feeds itself through its wires, or material that holds itself through Multi/Sub-Objects' slots; only what `from` reaches when it is given. Null when none does. */
export function slotLoop(doc: SceneDocument, table: "materials" | "maps", from?: string): string | null {
  const records = doc[table];
  if (!isRecord(records)) return null;
  return mapCycle(table === "maps" ? records : Object.fromEntries(Object.entries(records).filter(([, m]) => isRecord(m) && m.type === "multi")), from === undefined ? undefined : [from]);
}

/** A wire from a map back into itself, through other maps: the first map on a loop, or null. */
function mapCycle(maps: Record<string, { maps: Record<string, unknown> }>, from = Object.keys(maps)): string | null {
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const next of Object.values(maps[id]?.maps ?? {})) if (typeof next === "string" && Object.hasOwn(maps, next) && visit(next)) return true;
    state.set(id, 2);
    return false;
  };
  return from.find(visit) ?? null;
}

const isIndexList = (list: unknown, below: number, min: number) =>
  Array.isArray(list) && list.length >= min && list.every((i) => Number.isInteger(i) && i >= 0 && i < below);

/** What is wrong with an Editable Poly's mesh, or null: every index in range, every list the right length. */
function polyProblem(mesh: unknown): string | null {
  if (!isRecord(mesh)) return "is malformed";
  const { positions, polygons, materials, smoothing, uv, edges, surfaces } = mesh;
  if (!Array.isArray(positions) || positions.length % 3 || !positions.every((p) => typeof p === "number" && Number.isFinite(p))) return "has malformed positions";
  const vertices = positions.length / 3;
  if (!Array.isArray(polygons) || !polygons.every((p) => isIndexList(p, vertices, 3))) return "has a malformed polygon";
  for (const [name, list] of [["material ids", materials], ["smoothing groups", smoothing]] as const) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length !== polygons.length || !list.every((n) => Number.isInteger(n) && n >= 0 && n < (name === "material ids" ? 65536 : 2 ** 32))) return `has malformed ${name}`;
  }
  if (uv !== undefined) {
    if (!isRecord(uv) || !Array.isArray(uv.coords) || uv.coords.length % 2 || !uv.coords.every((c) => typeof c === "number" && Number.isFinite(c))) return "has malformed UVs";
    const faces = uv.faces;
    const coords = (uv.coords as unknown[]).length / 2;
    if (!Array.isArray(faces) || faces.length !== polygons.length || !faces.every((f, k) => isIndexList(f, coords, 3) && (f as unknown[]).length === (polygons[k] as unknown[]).length)) return "has UV faces that don't match its polygons";
  }
  if (edges !== undefined && (!isIndexList(edges, vertices, 0) || (edges as unknown[]).length % 2)) return "has malformed edges";
  return surfaces === undefined ? null : surfacesProblem(surfaces);
}

/**
 * Brings a document from before the Density Map and the Volume Grid up to date, in place; answers whether it changed
 * anything. Deterministic, so every studio and a room make the same document from the same one.
 * - A Fog Volume's Density From (and the `noise: true` before it) is gone. Noise becomes a Noise map in World XYZ in its
 *   Density Map slot, with its settings, and its keyed offsets and phase become the map's keys; a file becomes a Volume
 *   Grid in the same place, its extinction (Density over Fog Distance) its Density ×; even stays as it is.
 * A Direct light from before its Light Cone gets Overshoot, which is how it lit: the whole world.
 * The old settings each read as the renderers read them, a missing one as its fallback there, so what renders is the same.
 */
export function migrateDocument(doc: SceneDocument): boolean {
  // What a room is sent is checked after this (documentProblem): anything not shaped as a document is left to that.
  if (!isRecord(doc) || !isRecord(doc.objects) || !isRecord(doc.nodes) || (doc.maps !== undefined && !isRecord(doc.maps))) return false;
  let changed = false;
  const tracks = isRecord(doc.animation) && isRecord(doc.animation.tracks) ? doc.animation.tracks : undefined;
  const trackOf = (path: string) => tracks?.[trackId(path)];
  const moveTrack = (from: string, to: string | null, value: (v: number) => number = (v) => v) => {
    const track = trackOf(from);
    if (!isRecord(track) || !Array.isArray(track.keys) || !tracks) return;
    delete tracks[trackId(from)];
    if (to) tracks[trackId(to)] = { ...track, path: to, keys: track.keys.map((k) => (isRecord(k) && typeof k.v === "number" ? { ...k, v: value(k.v) } : k)) };
  };
  const num = (p: Record<string, unknown>, name: string, d: number) => (typeof p[name] === "number" && Number.isFinite(p[name]) ? (p[name] as number) : d);
  const OLD = ["source", "noise", "noiseType", "noiseSize", "noiseLow", "noiseHigh", "noiseLevels", "noisePhase", "noiseX", "noiseY", "noiseZ", "file", "grid"];
  for (const object of Object.values(doc.objects)) {
    const base = isRecord(object) ? object.base : undefined;
    // A Direct light saved before it had a cone lit the whole world, which is Overshoot.
    if (isRecord(base) && base.kind === "light" && base.type === "directLight" && isRecord(base.params) && base.params.overshoot === undefined) {
      base.params.overshoot = true;
      changed = true;
    }
    if (!isRecord(base) || base.kind !== "helper" || base.type !== "fogVolume" || !isRecord(base.params) || !OLD.some((k) => k in base.params)) continue;
    const p = base.params;
    const source = p.source === "noise" || p.source === "file" || p.source === "even" ? p.source : p.noise === true ? "noise" : "even";
    const at = `object:${object.id}/base/params`;
    changed = true;
    if (source === "file") {
      // Extinction a unit is Density over Fog Distance (lightView's fallbacks for a missing one: 1 and 1).
      const distance = Math.max(num(p, "distance", 1), 1e-6);
      base.type = "volumeGrid";
      base.params = {
        file: typeof p.file === "string" ? p.file : "",
        grid: typeof p.grid === "string" && p.grid.trim() ? p.grid : "density",
        density: num(p, "density", 1) / distance,
        color: typeof p.color === "string" ? p.color : "#ffffff",
        anisotropy: num(p, "anisotropy", 0),
        scatterGI: p.scatterGI === true,
      };
      moveTrack(`${at}/density`, `${at}/density`, (v) => v / distance);
      for (const k of [...OLD, "shape", "length", "width", "height", "radius", "distance"]) if (k !== "file" && k !== "grid") moveTrack(`${at}/${k}`, null);
      continue;
    }
    if (source === "noise") {
      let id = `${object.id}-density`;
      for (let k = 2; doc.maps?.[id]; k++) id = `${object.id}-density${k}`;
      const node = Object.values(doc.nodes).find((n) => isRecord(n) && n.object === object.id);
      const type = p.noiseType === "fractal" ? "Fractal" : p.noiseType === "turbulence" ? "Turbulence" : "Regular";
      doc.maps ??= {};
      doc.maps[id] = {
        id,
        name: `${node?.name ?? "Fog"} Density`,
        type: "noise",
        params: {
          coords: "World XYZ",
          noiseType: type,
          color1: "#000000",
          color2: "#ffffff",
          size: Math.max(num(p, "noiseSize", 40), 1e-6),
          low: num(p, "noiseLow", 0.3),
          high: num(p, "noiseHigh", 0.7),
          levels: num(p, "noiseLevels", 3),
          phase: num(p, "noisePhase", 0),
          offsetX: num(p, "noiseX", 0),
          offsetY: num(p, "noiseY", 0),
          offsetZ: num(p, "noiseZ", 0),
        },
        maps: {},
      };
      p.densityMap = id;
      const into: Record<string, string> = { noiseSize: "size", noiseLow: "low", noiseHigh: "high", noiseLevels: "levels", noisePhase: "phase", noiseX: "offsetX", noiseY: "offsetY", noiseZ: "offsetZ" };
      for (const [from, to] of Object.entries(into)) moveTrack(`${at}/${from}`, `map:${id}/params/${to}`);
    }
    for (const k of OLD) {
      delete p[k];
      moveTrack(`${at}/${k}`, null);
    }
  }
  return changed;
}
