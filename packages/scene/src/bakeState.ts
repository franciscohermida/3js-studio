// Whether light baked a while ago is still the light of a scene: what the scene was when it was handed over to be baked, in short, kept
// with the light; and what is otherwise now, by name. Light arrives late where another program bakes it: the scene may have been closed,
// changed, or be another one by then.
import type { Id, SceneDocument, SceneNode } from "./document.ts";
import { layerHidden, renderFlagsOf, wiredId } from "./document.ts";

/** One node, each part of it as a short text that changes with it. */
export interface NodeState {
  name: string;
  /** Where it is, with all it is linked to. */
  place: string;
  /** Its object and stack, with whatever these name: its surface, and so its bake UVs. */
  shape: string;
  /** Its material, and how it renders. */
  look: string;
}
export interface BakeState {
  /** Those the light is for. */
  baked: Id[];
  /** All that gives, blocks or colours light. */
  nodes: Record<Id, NodeState>;
}
export interface BakeChanges {
  moved: string[];
  /** Another surface, material or setting; a light's too. */
  changed: string[];
  added: string[];
  removed: string[];
  /** Those of the baked whose surface isn't the one that was baked any more, or that are gone: the light can't go on them. */
  lost: string[];
  /** Those it can go on. */
  fits: Id[];
}

/** 53 bits of a text (cyrb53, by bryc, github.com/bryc, in the public domain): two texts that differ are told apart, which is all that is asked of it. */
function short(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The node and all it is linked to, from itself up. */
function chain(doc: SceneDocument, node: SceneNode): SceneNode[] {
  const up = [node];
  for (let at = node.parent ? doc.nodes[node.parent] : undefined; at && !up.includes(at); at = at.parent ? doc.nodes[at.parent] : undefined) up.push(at);
  return up;
}

/** Cameras and helpers neither give light nor stand in its way. */
const matters = (doc: SceneDocument, node: SceneNode): boolean => {
  const kind = node.object && doc.objects[node.object]?.base.kind;
  return !!kind && kind !== "camera" && kind !== "helper" && !hiddenAt(doc, node);
};
const hiddenAt = (doc: SceneDocument, node: SceneNode) => !!node.hidden || layerHidden(doc, node) || !renderFlagsOf(node).renderable;

/** Reads a document's nodes in short, each record once however many share it. */
function reader(doc: SceneDocument) {
  const place = (node: SceneNode) => short(JSON.stringify([chain(doc, node).map((n) => n.transform), node.objectOffset ?? null]));
  const texts = new Map<Id, { text: string; names: Id[] }>();
  /** A record as text, and the other records it names wherever in it: an operand, a guide, a path, a map. */
  const record = (id: Id) => {
    let of = texts.get(id);
    if (of) return of;
    const node = doc.nodes[id];
    // A node that shapes another does it by where it is and what it shows
    const it = node ? [place(node), node.object] : (doc.objects[id] ?? doc.modifiers[id] ?? doc.materials?.[id] ?? doc.maps?.[id]);
    const names = new Set<Id>();
    const known = (v: string) => {
      const to = wiredId(v).id;
      if (to !== id && (doc.nodes[to] ?? doc.objects[to] ?? doc.modifiers[to] ?? doc.materials?.[to] ?? doc.maps?.[to])) names.add(to);
    };
    const text = JSON.stringify(it, function (this: unknown, key, v: unknown) {
      if (typeof v === "string") known(v);
      // What is picked in the stack or named there makes no surface
      return key === "selectionSets" || (this === it && key === "name") ? undefined : v;
    });
    texts.set(id, (of = { text: short(text ?? ""), names: [...names] }));
    return of;
  };
  const whole = (from: (Id | null | undefined)[]) => {
    const seen = new Set<Id>(from.filter((id): id is Id => !!id));
    const said: string[] = [];
    for (const id of seen) {
      const { text, names } = record(id);
      said.push(text);
      for (const n of names) seen.add(n);
    }
    return short(said.join(" "));
  };
  return (node: SceneNode): NodeState => ({
    name: node.name,
    place: place(node),
    shape: whole([node.object]),
    look: short(JSON.stringify([whole([node.material]), node.material ? null : node.wireColor, node.render ?? null, node.vray ?? null])),
  });
}

/** What the scene is now, for light baked on these nodes. */
export function bakeStateOf(doc: SceneDocument, baked: Id[]): BakeState {
  const read = reader(doc);
  const wants = new Set(baked);
  const nodes: BakeState["nodes"] = {};
  for (const node of Object.values(doc.nodes)) if (wants.has(node.id) || matters(doc, node)) nodes[node.id] = read(node);
  return { baked: baked.filter((id) => doc.nodes[id]), nodes };
}

/** Whether the light is of this scene, whatever became of it since: it still has some of what was baked. */
export const isOfScene = (was: BakeState, doc: SceneDocument): boolean => was.baked.some((id) => doc.nodes[id]);

/** What is otherwise in the scene now than when the light was handed over to be baked. */
export function bakeChanges(was: BakeState, doc: SceneDocument): BakeChanges {
  const now = bakeStateOf(doc, was.baked);
  const changes: BakeChanges = { moved: [], changed: [], added: [], removed: [], lost: [], fits: [] };
  for (const [id, before] of Object.entries(was.nodes)) {
    const at = now.nodes[id];
    if (!at) changes.removed.push(before.name);
    else {
      if (at.shape !== before.shape || at.look !== before.look) changes.changed.push(at.name);
      if (at.place !== before.place) changes.moved.push(at.name);
    }
  }
  for (const [id, { name }] of Object.entries(now.nodes)) if (!was.nodes[id]) changes.added.push(name);
  for (const id of was.baked) {
    if (now.nodes[id] && now.nodes[id].shape === was.nodes[id]?.shape) changes.fits.push(id);
    else changes.lost.push(now.nodes[id]?.name ?? was.nodes[id]?.name ?? id);
  }
  return changes;
}
export const isUnchanged = (c: BakeChanges): boolean => !(c.moved.length || c.changed.length || c.added.length || c.removed.length || c.lost.length);

/** The changes in words: "Table moved; Lamp is gone". A few names of each. */
export function changesText(c: BakeChanges): string {
  const names = (list: string[]) => (list.length > 4 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0]!);
  const said = (list: string[], one: string, many = one) => (list.length ? [`${names(list)} ${list.length > 1 ? many : one}`] : []);
  return [...said(c.moved, "moved"), ...said(c.changed, "changed"), ...said(c.added, "is new", "are new"), ...said(c.removed, "is gone", "are gone")].join("; ");
}
