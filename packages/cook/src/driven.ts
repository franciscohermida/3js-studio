// Which of an asset's inputs can change on the cooked meshes as they stand, and which need the cooker again.
import { type Id, interfaceOf, isLightType, type ModifierRecord, type Path, pathsOf, type SceneDocument, type SceneInput, type SceneObject, subtree } from "@3js-studio/scene";

import { graphPieces } from "./graph.ts";
import { operandNodesOf } from "./modifiers.ts";
import { picksOf } from "./picks.ts";

/** The nodes a modifier reads: a Boolean's operands, a Conform's targets, a picked path. */
export const readsOf = (m: ModifierRecord): Id[] => [...operandNodesOf(m), ...((m.params.before as Id[] | undefined) ?? []), ...picksOf(m).map((p) => p.node)];

/** The nodes a graph object's volumes are made from (Volume from Objects), which it names or gives the ids of. */
const piecesOf = (doc: SceneDocument, o: SceneObject | undefined): Id[] =>
  o?.base.kind === "graph" ? graphPieces(o.base.graph).flatMap((ref) => doc.nodes[ref]?.id ?? Object.values(doc.nodes).find((n) => n.name === ref)?.id ?? []) : [];

/**
 * Whether what an object places (another scene) can be drawn from that scene's own parts, each moved, hidden and lit by itself: a modifier on
 * the placement takes the scene as one piece, which only a cook gives.
 */
export const drawnFromParts = (doc: SceneDocument, object: SceneObject): boolean => object.base.kind === "scene" && !object.modifiers.some((m) => doc.modifiers[m] && doc.modifiers[m].enabled !== false);

/** The modifiers an input or a clip switches: what they are on may be bent at any time, off now or not. */
export function switchedModifiers(doc: SceneDocument): ReadonlySet<Id> {
  const paths = [...interfaceOf(doc).inputs.flatMap((i) => (i.type === "trigger" ? [] : pathsOf(doc, i))), ...Object.values(doc.animation?.tracks ?? {}).map((t) => t.path)];
  return new Set(paths.flatMap((p) => /^modifier:([^/]+)\/enabled$/.exec(p)?.[1] ?? []));
}

/** Whether another node's modifier, a Reference, or a graph's volume takes what an object places as geometry. */
function takenElsewhere(doc: SceneDocument, object: Id): boolean {
  const placing = new Set(Object.values(doc.nodes).flatMap((n) => (n.object === object ? [n.id] : [])));
  return Object.values(doc.objects).some((o) => (o.base.kind === "reference" && o.base.object === object) || piecesOf(doc, o).some((n) => placing.has(n)) || o.modifiers.some((m) => doc.modifiers[m] && readsOf(doc.modifiers[m]).some((n) => placing.has(n))));
}

/**
 * Whether a value given to a scene placed here changes geometry of this one's own: that of a node that takes the placed scene as one piece. What
 * it changes inside the placed scene is that scene's to say.
 */
export function valueCooksHere(doc: SceneDocument, object: Id): boolean {
  const o = doc.objects[object];
  if (!o) return false;
  const switched = o.modifiers.length ? switchedModifiers(doc) : null;
  return !drawnFromParts(doc, o) || o.modifiers.some((m) => switched!.has(m)) || takenElsewhere(doc, object);
}

const VALUE = /^object:([^/]+)\/base\/values\/([^/]+)$/;

/**
 * Whether a change to a path changes geometry, so what draws it must cook again. A place, a node hidden, a light and a
 * material don't: they change every frame for nothing. A place does when it parts a mesh from what its geometry was
 * made with: a Boolean cut by something that stays behind, a cutter moved under what it cuts, or a piece of a graph's volume. (Linked under it, a
 * cutter goes along, and the move is free.) A value given to a placed scene does when what it sets in that scene does: `sceneOf` has the
 * documents by their files. Left out, or where a document isn't there, such a value is taken to.
 */
export function needsCook(doc: SceneDocument, path: Path, sceneOf?: (file: string) => SceneDocument | null, within: readonly string[] = []): boolean {
  const [, object = "", key = ""] = VALUE.exec(path) ?? [];
  const placed = doc.objects[object]?.base;
  if (placed?.kind === "scene" && sceneOf && !within.includes(placed.file)) {
    if (valueCooksHere(doc, object)) return true;
    const inner = sceneOf(placed.file);
    return !inner || pathsSet(inner, key).some((p) => needsCook(inner, p, sceneOf, [...within, placed.file]));
  }
  const moved = /^node:([^/]+)\/transform\//.exec(path)?.[1];
  if (moved) {
    if (!doc.nodes[moved]) return false;
    const along = new Set(subtree(doc, moved).map((n) => n.id));
    return Object.values(doc.nodes).some((n) => {
      const o = n.object ? doc.objects[n.object] : undefined;
      const reads = [...(o?.modifiers ?? []).flatMap((m) => (doc.modifiers[m] ? readsOf(doc.modifiers[m]) : [])), ...piecesOf(doc, o)];
      return reads.some((other) => along.has(other) !== along.has(n.id));
    });
  }
  if (/^(node:[^/]+\/(hidden|extensions)|material:|map:)/.test(path)) return false;
  const base = doc.objects[/^object:([^/]+)\/base\/params\//.exec(path)?.[1] ?? ""]?.base;
  return !(base?.kind === "light" && isLightType(base.type));
}

/** What a value given to a placed scene sets in it, by its key: what that input drives, or the setting exposed by that name. */
const pathsSet = (inner: SceneDocument, key: string): Path[] => [
  ...interfaceOf(inner).inputs.flatMap((i) => (i.key === key && i.type !== "trigger" ? pathsOf(inner, i) : [])),
  ...(inner.asset?.exposed ?? []).flatMap((e) => (e.key === key ? [e.path] : [])),
];

/** Whether an input needs the cooker, for all or part of what it drives. `sceneOf`: `needsCook`'s. */
export const cookedInput = (doc: SceneDocument, input: SceneInput, sceneOf?: (file: string) => SceneDocument | null): boolean => pathsOf(doc, input).some((path) => needsCook(doc, path, sceneOf));
