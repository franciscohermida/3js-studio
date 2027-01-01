// Max's Merge: one document into another, as writes. Everything incoming gets new ids (`prefix:` before each, so
// nothing collides and two merges of one file can stand side by side), a name already taken goes on to its next free
// number as Max's Auto-Rename does, and a layer of the same name is the same layer. The caller applies the writes in one
// undo step.
import { animationOf, newAnimation, trackId, withKeys } from "./animation.ts";
import { isCable, withPoints } from "./cables.ts";
import { DEFAULT_LAYER, type Id, placedFilesOf, type SceneDocument, type Value } from "./document.ts";
import type { Path } from "./paths.ts";

export interface MergeOptions {
  prefix: string;
  /** A file's name inside the session, when the incoming scene names one already taken here. */
  source?: (source: string) => string;
}

/** What is new in the scene once merged, as path writes in an order that applies; and the new node ids. */
export function mergeWrites(doc: SceneDocument, incoming: SceneDocument, options: MergeOptions): { writes: { path: Path; value: unknown }[]; nodes: Id[] } {
  const id = (old: Id) => `${options.prefix}:${old}`;
  const writes: { path: Path; value: unknown }[] = [];
  const clone = <T>(v: T): T => structuredClone(v);

  const layerNamed = new Map(Object.values(doc.layers).map((l) => [l.name, l.id]));
  const layer = (old: Id): Id => {
    const name = incoming.layers[old]?.name;
    // The default layers meet whatever their label says.
    if (old === DEFAULT_LAYER) return DEFAULT_LAYER;
    return (name && layerNamed.get(name)) || id(old);
  };
  for (const l of Object.values(incoming.layers)) {
    if (l.id === DEFAULT_LAYER || layerNamed.has(l.name)) continue;
    writes.push({ path: `scene/layers/${id(l.id)}`, value: { ...clone(l), id: id(l.id), parent: l.parent ? layer(l.parent) : null } });
  }

  for (const m of Object.values(incoming.maps ?? {})) writes.push({ path: `map:${id(m.id)}`, value: { ...clone(m), id: id(m.id), maps: Object.fromEntries(Object.entries(m.maps).map(([slot, w]) => [slot, id(w)])) } });
  for (const m of Object.values(incoming.materials ?? {})) writes.push({ path: `material:${id(m.id)}`, value: { ...clone(m), id: id(m.id), maps: Object.fromEntries(Object.entries(m.maps).map(([slot, w]) => [slot, id(w)])) } });

  for (const m of Object.values(incoming.modifiers)) {
    const params = clone(m.params) as Record<string, Value>;
    // A Boolean's operands name nodes.
    if (Array.isArray(params.operands)) params.operands = params.operands.map((o) => (o && typeof o === "object" && !Array.isArray(o) && typeof o.id === "string" ? { ...o, id: id(o.id) } : o));
    // So do picked splines ({ node }: Path Deform's path, Array's spline), Loft's shapes ([{ at, node }]) and Conform's
    // targets (ids, and `id:base` where it stood before its stack): merged with them, or they would follow the scene's
    // own nodes of the same id.
    const picked = (v: Value): Value => (v && typeof v === "object" && !Array.isArray(v) && typeof (v as { node?: unknown }).node === "string" ? { ...v, node: id((v as { node: string }).node) } : v);
    for (const [name, value] of Object.entries(params)) {
      if (name === "operands") continue;
      if (Array.isArray(value)) params[name] = name === "shapes" ? value.map(picked) : m.type === "conform" && (name === "targets" || name === "before") ? value.map((t) => (typeof t === "string" ? (t.endsWith(":base") ? `${id(t.slice(0, -5))}:base` : id(t)) : t)) : value;
      else params[name] = picked(value);
    }
    writes.push({ path: `modifier:${id(m.id)}`, value: { ...m, id: id(m.id), params } });
  }

  for (const o of Object.values(incoming.objects)) {
    const object = clone(o);
    object.id = id(o.id);
    object.modifiers = o.modifiers.map(id);
    if (object.selectionSets) object.selectionSets = object.selectionSets.map((set) => ({ ...set, row: set.row === "base" ? "base" : id(set.row) }));
    if (object.base.kind === "reference") object.base.object = id(object.base.object);
    // A generator's guides are nodes, merged with it.
    if (object.base.kind === "generator") object.base.guides = Object.fromEntries(Object.entries(object.base.guides).map(([key, guide]) => [key, id(guide)]));
    if (isCable(object.base) && object.base.kind === "shape") object.base.params = withPoints(object.base.params, id);
    if (object.base.kind === "import" && options.source) object.base.source = options.source(object.base.source);
    writes.push({ path: `object:${object.id}`, value: object });
  }

  // A name already taken goes on to its next free number.
  const taken = new Set(Object.values(doc.nodes).map((n) => n.name));
  const named = (name: string) => {
    if (!taken.has(name)) {
      taken.add(name);
      return name;
    }
    const stem = name.replace(/\d+$/, "");
    for (let k = 1; ; k++) {
      const next = `${stem}${String(k).padStart(3, "0")}`;
      if (!taken.has(next)) {
        taken.add(next);
        return next;
      }
    }
  };
  const nodes: Id[] = [];
  for (const n of Object.values(incoming.nodes)) {
    nodes.push(id(n.id));
    writes.push({
      path: `node:${id(n.id)}`,
      value: { ...clone(n), id: id(n.id), name: named(n.name), parent: n.parent ? id(n.parent) : null, object: n.object ? id(n.object) : null, layer: layer(n.layer), ...(n.material ? { material: id(n.material) } : {}), ...(n.follows ? { follows: { ...clone(n.follows), point: id(n.follows.point) } } : {}), ...(n.lookAt ? { lookAt: id(n.lookAt) } : {}) },
    });
  }

  // The folder its placed scenes come from; a scene that places some from one already goes on with that (the caller refuses two that differ).
  // Before what it places, as undo needs it (editor's model.ts).
  if (incoming.placesFrom && incoming.placesFrom !== doc.placesFrom && placedFilesOf(incoming).length && (!doc.placesFrom || !placedFilesOf(doc).length)) writes.unshift({ path: "scene/placesFrom", value: incoming.placesFrom });

  if (incoming.selectionSets?.length) {
    const sets = [...(doc.selectionSets ?? []), ...incoming.selectionSets.map((s) => ({ ...s, nodes: s.nodes.map(id) }))];
    writes.push({ path: "scene/selectionSets", value: sets });
  }

  const tracks = Object.values(incoming.animation?.tracks ?? {});
  if (tracks.length) {
    if (!doc.animation) writes.push({ path: "scene/animation", value: newAnimation() });
    for (const t of tracks) {
      // A track's path starts with the record it animates: `node:<id>/transform/position`.
      const path = t.path.replace(/^(node|object|modifier|material|map):([^/]+)/, (_, kind: string, record: string) => `${kind}:${id(record)}`);
      writes.push({ path: `scene/animation/tracks/${trackId(path)}`, value: withKeys(t, clone(t.keys), path) });
    }
    const here = animationOf(doc);
    const there = incoming.animation!;
    // The segment grows to show what came in.
    if (there.start < here.start) writes.push({ path: "scene/animation/start", value: there.start });
    if (there.end > here.end) writes.push({ path: "scene/animation/end", value: there.end });
  }
  return { writes, nodes };
}

